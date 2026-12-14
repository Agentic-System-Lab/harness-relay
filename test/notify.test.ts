import { describe, expect, it } from 'vitest';
import {
  AlertTracker,
  adjustmentSnippet,
  alertDetail,
  alertFor,
  madeSince,
  needsOf,
  newConversationNews,
  projectAdjustmentTag,
  projectAdjustmentUrl,
  seenAfter,
  snippet,
  suggestedAdjustments,
  wanted,
  type AlertState,
  type Seen,
} from '../src/shared/notify';
import type { AgentConfig, ChatMessage, ConversationSummary } from '../src/shared/types';

const idle = (reply?: string): AlertState => ({ running: false, lastStatus: 'done', ...(reply ? { lastReplyId: reply } : {}) });
const seen = (state: AlertState, runFrom?: Seen['runFrom']): Seen => (runFrom ? { state, runFrom } : { state });
/** A run seen beginning after `from` (the latest reply then). */
const running = (from?: string, reply = from): Seen =>
  seen({ running: true, lastStatus: 'done', ...(reply ? { lastReplyId: reply } : {}) }, from ? { reply: from } : {});

describe('alertFor', () => {
  it('tells of a run that ended with a reply it did not have when it began, by how that reply ended', () => {
    expect(alertFor(running('m1', 'm2'), idle('m2'))).toBe('done');
    expect(alertFor(running('m1', 'm2'), { running: false, lastStatus: 'error', lastReplyId: 'm2' })).toBe('error');
    expect(alertFor(running(undefined, 'm1'), idle('m1'))).toBe('done');
    // Stopped by the user: no news.
    expect(alertFor(running('m1', 'm2'), { running: false, lastStatus: 'aborted', lastReplyId: 'm2' })).toBeUndefined();
    expect(alertFor(running('m1', 'm2'), running('m1', 'm2').state)).toBeUndefined();
  });

  it('tells of nothing for a run that ended without a reply of its own: a team designed, a run stopped before anyone answered', () => {
    expect(alertFor(running('m1'), idle('m1'))).toBeUndefined();
    expect(alertFor(running(), { running: false })).toBeUndefined();
  });

  it('tells of a run that ended when it was already running at the first look (its start not known)', () => {
    expect(alertFor(seen({ running: true, lastReplyId: 'm1' }), idle('m1'))).toBe('done');
  });

  it('tells of a run shorter than the time between two looks: a reply it did not have', () => {
    expect(alertFor(seen(idle('m1')), idle('m2'))).toBe('done');
    expect(alertFor(seen({ running: false }), idle('m1'))).toBe('done');
    expect(alertFor(seen(idle('m1')), idle('m1'))).toBeUndefined();
    expect(alertFor(seen(idle('m1')), { running: false, lastStatus: 'aborted', lastReplyId: 'm2' })).toBeUndefined();
    // A conversation not seen before (one branched from another, say) is no news by its replies.
    expect(alertFor(undefined, idle('m1'))).toBeUndefined();
  });

  it('tells once of what the user is needed for, the most urgent first, also in a conversation new to it', () => {
    expect(alertFor(running('m1'), { running: true, waiting: true })).toBe('approval');
    expect(alertFor(seen({ running: true, waiting: true }), { running: true, waiting: true })).toBeUndefined();
    expect(alertFor(running('m1', 'm2'), { running: false, asking: true, lastStatus: 'done', lastReplyId: 'm2' })).toBe('answer');
    expect(alertFor(undefined, { running: false, confirmTeam: true })).toBe('confirm');
    // A question asked while the team still runs (the answer is waited for once it stops).
    expect(alertFor(running('m1'), { running: true, asking: true })).toBeUndefined();
    // From one need to another.
    expect(alertFor(seen({ running: false, confirmTeam: true }), { running: true, waiting: true })).toBe('approval');
    // An approval answered and the run going on: nothing; then it ends with its reply.
    expect(alertFor(seen({ running: true, waiting: true }, { reply: 'm1' }), { running: true })).toBeUndefined();
    expect(alertFor(seen({ running: true, waiting: true, lastReplyId: 'm2' }, { reply: 'm1' }), idle('m2'))).toBe('done');
    // A run whose reply says its tracked goal is held up: that, not "done"; once only; a question comes first.
    const held = { running: false, blocked: true, lastStatus: 'done' as const, lastReplyId: 'm2' };
    expect(alertFor(running('m1'), held)).toBe('blocked');
    expect(alertFor(seen(held), held)).toBeUndefined();
    expect(alertFor(running('m1'), { ...held, asking: true })).toBe('answer');
    // The next reply (to the user's answer, or the next run) no longer says so: its own end is the news.
    expect(alertFor(seen({ running: true, blocked: true, lastReplyId: 'm2' }, { reply: 'm2' }), idle('m3'))).toBe('done');
  });

  it('tells once of a team Relay stopped at a limit and handed back, not of its reply done, until the team goes on', () => {
    const back = { running: false, handedBack: true, lastStatus: 'done' as const, lastReplyId: 'm2' };
    // The run that ran into the limit ended with a reply: the hand-back is the news, once.
    expect(alertFor(running('m1'), back)).toBe('handback');
    expect(alertFor(seen(back), back)).toBeUndefined();
    // Not while the team works (the note comes as its run ends).
    expect(alertFor(running('m1'), { ...back, running: true })).toBeUndefined();
    // A question, a goal held up, a team to confirm or an approval come first.
    expect(alertFor(running('m1'), { ...back, asking: true })).toBe('answer');
    expect(alertFor(running('m1'), { ...back, blocked: true })).toBe('blocked');
    expect(alertFor(running('m1'), { ...back, waiting: true })).toBe('approval');
    // Let the team continue: a run seen beginning remembers the need, and its new reply ends it: that reply's end is the news.
    const going = seenAfter(seen(back), { running: true, lastReplyId: 'm2' });
    expect(going.runFrom).toEqual({ reply: 'm2', need: 'handback' });
    expect(alertFor(going, idle('m3'))).toBe('done');
    // A Continue stopped before anyone answered: still handed back, nothing new.
    expect(alertFor(going, back)).toBeUndefined();
    // Handed back again by the next run's own limit: news again.
    expect(alertFor(going, { ...back, lastReplyId: 'm3' })).toBe('handback');
  });

  it('remembers the reply a run began after, through the looks while it runs', () => {
    const begun = seenAfter(seen(idle('m1')), { running: true, lastReplyId: 'm2' });
    expect(begun.runFrom).toEqual({ reply: 'm1' });
    expect(seenAfter(begun, { running: true, waiting: true, lastReplyId: 'm2' }).runFrom).toEqual({ reply: 'm1' });
    expect(seenAfter(seen({ running: false }), { running: true }).runFrom).toEqual({});
    // Already running at the first look: after its latest reply, unless that one is still being written.
    expect(seenAfter(undefined, { running: true, lastStatus: 'done', lastReplyId: 'm1' }).runFrom).toEqual({ reply: 'm1' });
    expect(seenAfter(undefined, { running: true, lastStatus: 'streaming', lastReplyId: 'm1' }).runFrom).toBeUndefined();
    expect(seenAfter(begun, idle('m2'))).toEqual({ state: idle('m2') });
  });

  it('tells nothing of what the user was needed for when a run began, back once it is over with no reply of its own; a new need is news', () => {
    const asking: AlertState = { ...idle('q1'), asking: true };
    // The run that takes the user's answer, seen while it is set up (the question is still there).
    const answering = seenAfter(seen(asking), { ...asking, running: true });
    expect(answering.runFrom).toEqual({ reply: 'q1', need: 'answer' });
    expect(alertFor(seen(asking), answering.state)).toBeUndefined();
    // It could not start: the question still waits, and the user was told of it.
    expect(alertFor(answering, asking)).toBeUndefined();
    // It went on, and an agent asked again, in a reply of its own; or waited for an approval.
    expect(alertFor(answering, { ...idle('q2'), asking: true })).toBe('answer');
    expect(alertFor(seenAfter(answering, { running: true, lastReplyId: 'q1' }), { running: true, waiting: true, lastReplyId: 'q1' })).toBe(
      'approval',
    );
    // A run that began with nothing needed, then left a question: news.
    expect(seenAfter(seen(idle('m1')), { running: true, lastReplyId: 'm1' }).runFrom).toEqual({ reply: 'm1' });
    expect(alertFor(running('m1', 'm1'), { ...idle('m1'), asking: true })).toBe('answer');
  });

  it('sorts kinds into what a browser asks for', () => {
    expect(needsOf({ running: true, waiting: true, confirmTeam: true })).toBe('approval');
    expect(needsOf({ running: false, blocked: true })).toBe('blocked');
    expect(needsOf({ running: true, blocked: true })).toBeUndefined();
    expect(needsOf({ running: false, handedBack: true })).toBe('handback');
    expect(needsOf({ running: true, handedBack: true })).toBeUndefined();
    expect(needsOf({ running: false, handedBack: true, blocked: true })).toBe('blocked');
    expect(needsOf({ running: false, handedBack: true, asking: true })).toBe('answer');
    expect(wanted('handback', { done: false, needs: true })).toBe(true);
    expect(wanted('handback', { done: true, needs: false })).toBe(false);
    expect(wanted('blocked', { done: false, needs: true })).toBe(true);
    expect(wanted('blocked', { done: true, needs: false })).toBe(false);
    expect(wanted('done', { done: true, needs: false })).toBe(true);
    expect(wanted('error', { done: false, needs: true })).toBe(false);
    expect(wanted('answer', { done: false, needs: true })).toBe(true);
  });
});

describe('AlertTracker', () => {
  const summary = (id: string, s: AlertState): ConversationSummary => ({ id, title: id, createdAt: 0, updatedAt: 0, agents: [], ...s });
  const kinds = (t: AlertTracker, list: ConversationSummary[]) => t.next(list).map((x) => [x.conv.id, x.kind]);

  it('starts with the first list, then tells what changed from one list to the next', () => {
    const t = new AlertTracker();
    expect(kinds(t, [summary('a', { running: true, lastReplyId: 'a1' }), summary('b', idle('b1'))])).toEqual([]);
    expect(kinds(t, [summary('a', idle('a2')), summary('b', idle('b1')), summary('c', { running: false, confirmTeam: true })])).toEqual([
      ['a', 'done'],
      ['c', 'confirm'],
    ]);
    expect(kinds(t, [summary('a', idle('a2')), summary('b', idle('b2')), summary('c', { running: false, confirmTeam: true })])).toEqual([
      ['b', 'done'],
    ]);
  });

  it("tells of nothing for a lead agent that designed a team and the run that ended without a reply, then of the team's reply", () => {
    const t = new AlertTracker();
    t.next([summary('a', idle('a1'))]);
    expect(kinds(t, [summary('a', { running: true, lastReplyId: 'a1' })])).toEqual([]);
    // The design run ended, and the team's run has not begun yet.
    expect(kinds(t, [summary('a', idle('a1'))])).toEqual([]);
    expect(kinds(t, [summary('a', { running: true, lastReplyId: 'a2' })])).toEqual([]);
    expect(kinds(t, [summary('a', idle('a2'))])).toEqual([['a', 'done']]);
  });

  it('tells once of a question, also when the run that takes the answer was seen being set up and could not start', () => {
    const t = new AlertTracker();
    t.next([summary('a', idle('a1'))]);
    const asking = summary('a', { ...idle('a2'), asking: true });
    expect(kinds(t, [asking])).toEqual([['a', 'answer']]);
    expect(kinds(t, [summary('a', { ...idle('a2'), asking: true, running: true })])).toEqual([]);
    expect(kinds(t, [asking])).toEqual([]);
    // Answered again: the team went on and finished.
    expect(kinds(t, [summary('a', { running: true, lastReplyId: 'a2' })])).toEqual([]);
    expect(kinds(t, [summary('a', idle('a3'))])).toEqual([['a', 'done']]);
  });

  it('tells of nothing for a run first seen going that ends without a reply of its own, and of one whose reply was being written', () => {
    const t = new AlertTracker();
    t.next([
      summary('a', { running: true, lastStatus: 'done', lastReplyId: 'a1' }),
      summary('b', { running: true, lastStatus: 'streaming', lastReplyId: 'b1' }),
    ]);
    expect(kinds(t, [summary('a', idle('a1')), summary('b', idle('b1'))])).toEqual([['b', 'done']]);
  });

  it('tells of nothing for a branch just made, also one that waits for the answer to the question it was branched at', () => {
    const t = new AlertTracker();
    t.next([summary('a', idle('a1'))]);
    const branch = summary('b', {
      running: false,
      asking: true,
      lastStatus: 'done',
      lastReplyId: 'a1',
      branchFrom: { id: 'a', title: 'a' },
    });
    expect(kinds(t, [summary('a', idle('a1')), branch])).toEqual([]);
    // From then on it is one like any other.
    expect(kinds(t, [summary('a', idle('a1')), { ...branch, asking: false, running: true }])).toEqual([]);
    expect(kinds(t, [summary('a', idle('a1')), { ...branch, asking: false, lastReplyId: 'b2' }])).toEqual([['b', 'done']]);
  });

  it('starts again after reset()', () => {
    const t = new AlertTracker();
    t.next([summary('a', { running: true })]);
    t.reset();
    expect(kinds(t, [summary('a', idle('a1'))])).toEqual([]);
    expect(kinds(t, [summary('a', idle('a2'))])).toEqual([['a', 'done']]);
  });

  describe('on complete lists (the server’s)', () => {
    const first = [summary('a', idle('a1'))];

    it('tells of a chat made and answered between two looks, its run over or still ending, and only once', () => {
      const t = new AlertTracker(true);
      t.next(first);
      // Made, answered and over before the next look.
      expect(kinds(t, [...first, summary('b', idle('b1'))])).toEqual([['b', 'done']]);
      expect(kinds(t, [...first, summary('b', idle('b1'))])).toEqual([]);
      // Made and answered, its run still ending at the next look (its team checks): told once it is over.
      expect(kinds(t, [...first, summary('c', { running: true, lastStatus: 'done', lastReplyId: 'c1' })])).toEqual([]);
      expect(kinds(t, [...first, summary('c', idle('c1'))])).toEqual([['c', 'done']]);
      expect(kinds(t, [...first, summary('c', idle('c1'))])).toEqual([]);
      // Its reply still being written, or not begun: told once the run ends with one.
      expect(kinds(t, [...first, summary('d', { running: true, lastStatus: 'streaming', lastReplyId: 'd1' })])).toEqual([]);
      expect(kinds(t, [...first, summary('d', { running: false, lastStatus: 'error', lastReplyId: 'd1' })])).toEqual([['d', 'error']]);
      expect(kinds(t, [...first, summary('e', { running: true })])).toEqual([]);
      expect(kinds(t, [...first, summary('e', { running: false })])).toEqual([]);
    });

    it('tells of what a chat made since the last look needs, not of its reply besides, and nothing of a branch', () => {
      const t = new AlertTracker(true);
      t.next(first);
      expect(kinds(t, [...first, summary('b', { ...idle('b1'), asking: true })])).toEqual([['b', 'answer']]);
      const branch = { branchFrom: { id: 'a', title: 'a' } };
      // A branch's replies were copied: its first look is no news, and its run that ends without a reply of its
      // own is none either.
      expect(kinds(t, [...first, summary('c', { ...idle('a1'), ...branch })])).toEqual([]);
      expect(kinds(t, [...first, summary('d', { running: true, lastStatus: 'done', lastReplyId: 'a1', ...branch })])).toEqual([]);
      expect(kinds(t, [...first, summary('d', { ...idle('a1'), ...branch })])).toEqual([]);
    });

    it('takes the first list, and the first after reset(), as where it starts, as on the page', () => {
      const t = new AlertTracker(true);
      expect(kinds(t, [summary('a', idle('a1')), summary('b', { running: true, lastReplyId: 'b1' })])).toEqual([]);
      expect(kinds(t, [summary('a', idle('a1')), summary('b', idle('b1'))])).toEqual([]);
      t.reset();
      expect(kinds(t, [summary('c', idle('c1'))])).toEqual([]);
    });

    it('is not how the page’s tracker reads a conversation that only came into its page', () => {
      const t = new AlertTracker();
      t.next(first);
      expect(kinds(t, [...first, summary('b', idle('b1'))])).toEqual([]);
      expect(kinds(t, [...first, summary('c', { running: true, lastStatus: 'done', lastReplyId: 'c1' })])).toEqual([]);
      expect(kinds(t, [...first, summary('c', idle('c1'))])).toEqual([]);
    });

    it('remembers a chat made since the last look as running from no reply of its own, with what it needs', () => {
      expect(madeSince({ running: true, lastStatus: 'done', lastReplyId: 'c1' })).toEqual({
        state: { running: true, lastStatus: 'done', lastReplyId: 'c1' },
        runFrom: {},
      });
      expect(madeSince({ running: true, waiting: true }).runFrom).toEqual({ need: 'approval' });
      // Not running, or a branch: as any conversation first seen.
      expect(madeSince(idle('c1'))).toEqual(seenAfter(undefined, idle('c1')));
      const branch: AlertState = { running: true, lastStatus: 'done', lastReplyId: 'a1', branchFrom: { id: 'a', title: 'a' } };
      expect(madeSince(branch)).toEqual(seenAfter(undefined, branch));
      expect(newConversationNews({ running: false, lastReplyId: 'x', lastStatus: 'error' })).toBe('error');
      expect(newConversationNews({ running: false, lastReplyId: 'x', lastStatus: 'aborted' })).toBeUndefined();
      expect(newConversationNews({ running: false, lastStatus: 'done' })).toBeUndefined();
      expect(newConversationNews({ running: true, lastReplyId: 'x', lastStatus: 'done' })).toBeUndefined();
    });
  });
});

describe('alertDetail', () => {
  const agents = [
    { id: 'a1', name: 'Claude' },
    { id: 'a2', name: 'Codex' },
  ] as AgentConfig[];
  const reply = (agentId: string, text: string, more: Partial<ChatMessage> = {}): ChatMessage => ({
    id: `${agentId}-${text.length}`,
    author: { kind: 'agent', agentId },
    createdAt: 0,
    parts: [{ type: 'text', text }],
    status: 'done',
    ...more,
  });

  it('names the agent that replied last and what it said, as one short line', () => {
    const messages = [
      reply('a1', 'First'),
      reply('a2', '## Done\n\nI fixed **the login** page.\n\n```ts\ncode()\n```\nSee [the diff](x).'),
    ];
    expect(alertDetail({ agents, messages }, 'done')).toEqual({ agent: 'Codex', text: 'Done I fixed the login page. See the diff.' });
    expect(alertDetail({ agents, messages: [reply('a1', 'x', { status: 'error', error: 'Claude Code exited (1)' })] }, 'error')).toEqual({
      agent: 'Claude',
      text: 'Claude Code exited (1)',
    });
  });

  it('gives the question asked, without its marker, and the command an approval waits on', () => {
    const asked = reply('a1', 'Which database should I use? [ASK_USER]', { asked: true });
    expect(alertDetail({ agents, messages: [asked, reply('a2', 'later')] }, 'answer')).toEqual({
      agent: 'Claude',
      text: 'Which database should I use?',
    });
    const approval: ChatMessage = {
      ...reply('a2', ''),
      agentName: 'Codex (old name)',
      parts: [{ type: 'approval', id: 'p1', kind: 'command', detail: 'npm install', status: 'pending' }],
      status: 'streaming',
    };
    expect(alertDetail({ agents, messages: [approval] }, 'approval')).toEqual({ agent: 'Codex (old name)', text: 'npm install' });
    expect(alertDetail({ agents, messages: [approval] }, 'confirm')).toEqual({});
    // "Approve for me": one the lead agent still reviews waits for nobody yet; the one it flagged does.
    const reviewing: ChatMessage = {
      ...approval,
      parts: [
        { type: 'approval', id: 'p2', kind: 'command', detail: 'git push', status: 'pending', review: { status: 'flagged' } },
        { type: 'approval', id: 'p3', kind: 'command', detail: 'npm test', status: 'pending', review: { status: 'reviewing' } },
      ],
    };
    expect(alertDetail({ agents, messages: [reviewing] }, 'approval')).toEqual({ agent: 'Codex (old name)', text: 'git push' });
    // What an agent asked to send waits in the outbox: the notification names it, by its card's title.
    const outbox: ChatMessage = {
      ...reply('a1', 'I wrote to Bob.'),
      parts: [
        { type: 'text', text: 'I wrote to Bob.' },
        {
          type: 'outbox',
          id: 'o1',
          tool: 'mail_send',
          title: 'Mail to bob@example.com: "Shipped"',
          preview: { fields: [] },
          status: 'pending',
        },
      ],
    };
    expect(alertDetail({ agents, messages: [outbox, reply('a2', 'later')] }, 'approval')).toEqual({
      agent: 'Claude',
      text: 'Mail to bob@example.com: "Shipped"',
    });
    // A reply that says its tracked goal is held up: what holds it up.
    const held: ChatMessage = {
      ...reply('a2', 'CI is red.'),
      parts: [
        { type: 'text', text: 'CI is red.' },
        { type: 'progress', status: 'blocked', text: 'Needs a new deploy key from you' },
      ],
    };
    expect(alertDetail({ agents, messages: [held] }, 'blocked')).toEqual({ agent: 'Codex', text: 'Needs a new deploy key from you' });
    expect(alertDetail({ agents, messages: [reply('a1', 'fine')] }, 'blocked')).toEqual({});
    const sent: ChatMessage = { ...outbox, parts: outbox.parts.map((p) => (p.type === 'outbox' ? { ...p, status: 'sent' as const } : p)) };
    expect(alertDetail({ agents, messages: [sent] }, 'approval')).toEqual({});
    expect(alertDetail({ agents, messages: [] }, 'done')).toEqual({});
  });

  it("gives Relay's note that handed the chat back, with no agent, while nothing came after it but its own notes", () => {
    const note = (text: string, handBack?: 'relay' | 'job-wakes'): ChatMessage => ({
      id: `note-${text.length}`,
      author: { kind: 'system' },
      createdAt: 0,
      parts: [{ type: 'text', text, ...(handBack ? { handBack } : {}) }],
      status: 'done',
    });
    const limit = note('Reached the relay limit (10 hand-offs); back to you. Press "Let the team continue" to keep going.', 'relay');
    const messages = [reply('a1', 'Over to @Codex'), limit, note('The lead member reviewed the replies.')];
    expect(alertDetail({ agents, messages }, 'handback')).toEqual({
      text: 'Reached the relay limit (10 hand-offs); back to you. Press "Let the team continue" to keep going.',
      handBack: 'relay',
    });
    // A reply after it: the chat went on, nothing to tell.
    expect(alertDetail({ agents, messages: [...messages, reply('a2', 'Done')] }, 'handback')).toEqual({});
  });

  it('cuts a long reply short', () => {
    const line = snippet('word '.repeat(100));
    expect(line.length).toBeLessThanOrEqual(140);
    expect(line.endsWith('…')).toBe(true);
  });

  it('surfaces only non-empty proposed project adjustments (never retries or other states) and builds their alert details', () => {
    const item = { kind: 'reopen' as const, id: 'a1', cardId: 'card-1', title: 'Collect the notes', reason: 'Changed' };
    expect(suggestedAdjustments(undefined)).toEqual([]);
    expect(suggestedAdjustments({ state: 'planning', items: [item] })).toEqual([]);
    expect(suggestedAdjustments({ state: 'applying', items: [item] })).toEqual([]);
    expect(suggestedAdjustments({ state: 'failed', items: [item] })).toEqual([]);
    expect(suggestedAdjustments({ state: 'proposed', items: [] })).toEqual([]);
    expect(suggestedAdjustments({ state: 'proposed', items: [item], retryIds: ['a1'] })).toEqual([]);
    expect(suggestedAdjustments({ state: 'proposed', items: [item] })).toEqual([item]);
    expect(adjustmentSnippet([{ title: 'Verify owners' }, { title: 'Collect the notes' }])).toBe('Verify owners · Collect the notes');
    expect(adjustmentSnippet([])).toBeUndefined();
    expect(projectAdjustmentUrl('g/1')).toBe('/#/task/g%2F1/adjustments');
    expect(projectAdjustmentTag('g1')).toBe('relay-project-adjustments-g1');
    expect(wanted('adjustments', { done: false, needs: true })).toBe(true);
    expect(wanted('adjustments', { done: true, needs: false })).toBe(false);
  });
});
