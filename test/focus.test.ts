import { describe, expect, it } from 'vitest';
import { LEAD_SKILL_AGENT_ID, type ChatMessage, type MessagePart } from '../src/shared/types';
import { segments } from '../src/web/chat';
import {
  answerIndex,
  browserStorage,
  answerText,
  DIGEST_LINE_CHARS,
  firstSentence,
  flagged,
  FOCUS_KEY,
  FOCUS_LEAD,
  focusReading,
  foldsAway,
  leadCut,
  needsYou,
  READ_LIMIT,
  readPositions,
  recordsRead,
  atReadingEnd,
  landingStep,
  readUpToNow,
  replyFolds,
  revisitSince,
  roundDigest,
  digestBefore,
  asksForReview,
  digestLanding,
  landingReview,
  saveFocusReading,
  segmentLayer,
  segmentLayers,
  sharedDigestBeforeReview,
  sharedDigestPartShown,
  sharedDigestShown,
  sharedReplyClipped,
  sharedReplyFolds,
  sharedRoundDigest,
  sharedSegmentHidden,
  startsRound,
  waitsOnUser,
  withReadPosition,
  type FoldFacts,
  type SharedFoldFacts,
} from '../src/web/focus';
import { waitingDecisions } from '../src/web/chat';
import { askingReplies } from '../src/shared/ask';
import { highlightsByReply } from '../src/shared/review';
import { messagesUpTo } from '../src/web/share';

let n = 0;
const text = (t: string): MessagePart => ({ type: 'text', text: t });
const tool = (): MessagePart => ({ type: 'tool', id: `t${++n}`, name: 'Bash', status: 'done' }) as MessagePart;
const user = (id: string, t = 'Question'): ChatMessage => ({
  id,
  author: { kind: 'user' },
  createdAt: ++n,
  parts: [text(t)],
  status: 'done',
});
const reply = (id: string, agentId: string, parts: MessagePart[] | string, more: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  author: { kind: 'agent', agentId },
  agentName: agentId === LEAD_SKILL_AGENT_ID ? 'Lead' : agentId,
  createdAt: ++n,
  parts: typeof parts === 'string' ? [text(parts)] : parts,
  status: 'done',
  ...more,
});
const review = (id: string, more: Record<string, unknown> = {}): ChatMessage =>
  ({
    id,
    author: { kind: 'system' },
    createdAt: ++n,
    parts: [],
    status: 'done',
    review: { status: 'ready', lead: { provider: 'claude' }, summary: 'The team agrees on B.', highlights: [], ...more },
  }) as unknown as ChatMessage;

class MemoryStorage {
  map = new Map<string, string>();
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
}

describe('focusReading', () => {
  it('is unknown until this browser saw the setting (every reply whole until the server says), then keeps what it saw last', () => {
    const s = new MemoryStorage();
    expect(focusReading(s)).toBeUndefined();
    s.setItem(FOCUS_KEY, 'maybe');
    expect(focusReading(s)).toBeUndefined();
    saveFocusReading(s, false);
    expect(s.getItem(FOCUS_KEY)).toBe('off');
    expect(focusReading(s)).toBe(false);
    saveFocusReading(s, true);
    expect(s.getItem(FOCUS_KEY)).toBe('on');
    expect(focusReading(s)).toBe(true);
  });

  it('reads as unknown, and keeps nothing, where storage is refused or there is none', () => {
    const refused = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    expect(focusReading(refused)).toBeUndefined();
    expect(() => saveFocusReading(refused, false)).not.toThrow();
    expect(focusReading(undefined)).toBeUndefined();
    // Outside a page (these tests, the server): no storage at all.
    expect(browserStorage()).toBeUndefined();
  });
});

describe('layers', () => {
  it("takes the first text after a reply's last tool calls as its answer, and what it said before as detail", () => {
    const segs = segments([text('Let me look.'), tool(), text('Found it: the answer is B.'), text('More on B.')]);
    expect(segs.map((s) => s.kind)).toEqual(['text', 'activity', 'text', 'text']);
    expect(answerIndex(segs)).toBe(2);
    expect(segmentLayers(segs)).toEqual(['detail', 'detail', 'know', 'detail']);
  });

  it('takes the last text when no text follows the tool calls, and finds none in a reply of tool calls alone', () => {
    expect(answerIndex(segments([text('Doing it.'), tool()]))).toBe(0);
    expect(answerIndex(segments([text('One.'), text('Two.')]))).toBe(0);
    expect(answerIndex(segments([tool()]))).toBe(-1);
    expect(answerIndex([])).toBe(-1);
  });

  it('keeps every card that asks the user or tells them something in sight; only detail folds away', () => {
    for (const kind of [
      'approval',
      'outbox',
      'handover',
      'secrets',
      'command',
      'command-changed',
      'steps',
      'interactive',
      'ui',
      'schedule',
    ] as const)
      expect(segmentLayer(kind, false)).toBe('act');
    for (const kind of ['progress', 'memory', 'task', 'notice', 'job', 'html-widget'] as const)
      expect(segmentLayer(kind, false)).toBe('know');
    expect(segmentLayer('text', true)).toBe('know');
    expect(segmentLayer('text', false)).toBe('detail');
    expect(segmentLayer('activity', false)).toBe('detail');
    expect(segmentLayer('todo', false)).toBe('detail');
    expect(segmentLayer('approvals', false, false)).toBe('detail');
    expect(segmentLayer('approvals', false, true)).toBe('know');
    expect(foldsAway('detail')).toBe(true);
    expect(foldsAway('know')).toBe(false);
    expect(foldsAway('act')).toBe(false);
  });

  it('folds routine allowed approvals as detail while keeping declined, withdrawn or expired approvals visible in focus reading', () => {
    const routineSegs = segments(
      [
        text('Checking Pages.'),
        { type: 'approval', id: 'a1', kind: 'other', detail: '{"app":"Pages"}', status: 'allowed', always: true, auto: true },
        text('Updated the layout.'),
      ],
      false,
    );
    expect(routineSegs.map((s) => s.kind)).toEqual(['text', 'approvals', 'text']);
    expect(answerIndex(routineSegs)).toBe(2);
    expect(segmentLayers(routineSegs, false)).toEqual(['detail', 'detail', 'know']);

    const deniedSegs = segments(
      [
        text('Trying to publish.'),
        { type: 'approval', id: 'a2', kind: 'command', detail: 'npm publish', status: 'denied', note: 'Not now' },
        text('Skipped publishing.'),
      ],
      false,
    );
    expect(segmentLayers(deniedSegs, false)).toEqual(['detail', 'know', 'know']);

    const pendingSegs = segments([{ type: 'approval', id: 'a3', kind: 'command', detail: 'npm publish', status: 'pending' }], true);
    expect(segmentLayers(pendingSegs, true)).toEqual(['act']);
  });

  it('counts a review highlight as flagging a reply unless it is only a note', () => {
    expect(flagged(undefined)).toBe(false);
    expect(flagged([])).toBe(false);
    expect(flagged([{ kind: 'note' }])).toBe(false);
    expect(flagged([{ kind: 'note' }, { kind: 'risk' }])).toBe(true);
    for (const kind of ['decision', 'conflict', 'verify'] as const) expect(flagged([{ kind }])).toBe(true);
  });
});

describe('replyFolds', () => {
  const base: FoldFacts = { focus: true, live: false, waiting: false, flagged: false, failed: false, opened: false, more: true };

  it('folds a finished reply with more to it in focus reading', () => {
    expect(replyFolds(base)).toBe(true);
  });

  it.each(['live', 'waiting', 'flagged', 'failed', 'opened'] as const)('never folds a reply that is %s', (key) => {
    expect(replyFolds({ ...base, [key]: true })).toBe(false);
  });

  it('never folds outside focus reading, nor with nothing to fold', () => {
    expect(replyFolds({ ...base, focus: false })).toBe(false);
    expect(replyFolds({ ...base, more: false })).toBe(false);
  });

  it('counts a reply as waited on when the team stopped for it, and when it is still to be answered while the team replies to another card', () => {
    expect(waitsOnUser({})).toBe(false);
    expect(waitsOnUser({ waitingAnswer: true })).toBe(true);
    // A asked, B gave steps; the user answered B and the team runs: A's question still waits, and stays in sight.
    expect(waitsOnUser({ answerLater: true })).toBe(true);
    expect(replyFolds({ ...base, waiting: waitsOnUser({ answerLater: true }) })).toBe(false);
  });
});

describe('sharedReplyFolds & shared-page zero-JS clipping', () => {
  const base: SharedFoldFacts = {
    isAgent: true,
    passed: false,
    live: false,
    waiting: false,
    flagged: false,
    failed: false,
    hasVisibleDetail: false,
    hasLeadCut: true,
  };

  it('folds eligible finished agent replies with surviving detail text, a lead cut, or both', () => {
    expect(sharedReplyFolds(base)).toBe(true);
    expect(sharedReplyFolds({ ...base, hasVisibleDetail: true, hasLeadCut: false })).toBe(true);
    expect(sharedReplyFolds({ ...base, hasVisibleDetail: true, hasLeadCut: true })).toBe(true);
  });

  it('never folds non-agent, passed, live, waiting, flagged, failed, or empty-after-strip replies', () => {
    expect(sharedReplyFolds({ ...base, isAgent: false })).toBe(false);
    expect(sharedReplyFolds({ ...base, passed: true })).toBe(false);
    expect(sharedReplyFolds({ ...base, live: true })).toBe(false);
    expect(sharedReplyFolds({ ...base, waiting: true })).toBe(false);
    expect(sharedReplyFolds({ ...base, flagged: true })).toBe(false);
    expect(sharedReplyFolds({ ...base, failed: true })).toBe(false);
    // Short reply whose only detail was tool calls dropped by SHARE_DROP: no no-op toggle.
    expect(sharedReplyFolds({ ...base, hasVisibleDetail: false, hasLeadCut: false })).toBe(false);
  });

  it('clips only when folded, :has() is supported, details is closed, and no quote inside is targeted', () => {
    expect(sharedReplyClipped({ folds: true, hasSupport: true, detailsOpen: false, quoteTargeted: false })).toBe(true);
    expect(sharedReplyClipped({ folds: false, hasSupport: true, detailsOpen: false, quoteTargeted: false })).toBe(false);
    expect(sharedReplyClipped({ folds: true, hasSupport: false, detailsOpen: false, quoteTargeted: false })).toBe(false);
    expect(sharedReplyClipped({ folds: true, hasSupport: true, detailsOpen: true, quoteTargeted: false })).toBe(false);
    expect(sharedReplyClipped({ folds: true, hasSupport: true, detailsOpen: false, quoteTargeted: true })).toBe(false);
  });

  it('hides only the detail layer on shared pages, never the answer, cards that ask, or notes', () => {
    const closed = { folds: true, hasSupport: true, detailsOpen: false, quoteTargeted: false };
    expect(sharedSegmentHidden({ ...closed, kind: 'text', answer: false })).toBe(true);
    expect(sharedSegmentHidden({ ...closed, kind: 'text', answer: true })).toBe(false);
    expect(sharedSegmentHidden({ ...closed, kind: 'steps', answer: false })).toBe(false);
    expect(sharedSegmentHidden({ ...closed, kind: 'ui', answer: false })).toBe(false);
    expect(sharedSegmentHidden({ ...closed, kind: 'approval', answer: false })).toBe(false);
    expect(sharedSegmentHidden({ ...closed, kind: 'progress', answer: false })).toBe(false);
    expect(sharedSegmentHidden({ ...closed, kind: 'html-widget', answer: false })).toBe(false);
    expect(sharedSegmentHidden({ ...closed, detailsOpen: true, kind: 'text', answer: false })).toBe(false);
    expect(sharedSegmentHidden({ ...closed, quoteTargeted: true, kind: 'text', answer: false })).toBe(false);
  });

  it('respects upTo slicing for lead review flags while still recognizing answered vs waiting questions from full conversation history', () => {
    const r1 = reply('r1', 'a1', 'Which database? [ASK_USER]', { asked: true });
    const u2 = user('u2', 'Use Postgres.');
    const r2 = reply('r2', 'a1', [text('Investigating schema.'), tool(), text('Postgres fits.')]);
    const rev2 = review('v2', { highlights: [{ kind: 'risk', messageId: 'r2', agentName: 'a1', note: 'Missing migration' }] });
    const all = [user('u1'), r1, u2, r2, rev2];

    // Slicing upTo r1: r1 was already answered in the full conversation (u2 followed it), so askingReplies(all) is empty and r1 can fold.
    const upToR1 = messagesUpTo(all, 'r1')!;
    const waitingAll = new Set(askingReplies(all, undefined).map((m) => m.id));
    expect(waitingAll.has('r1')).toBe(false);
    expect(
      sharedReplyFolds({
        isAgent: true,
        passed: false,
        live: false,
        waiting: waitingAll.has('r1'),
        flagged: flagged(highlightsByReply(upToR1).get('r1')?.highlights),
        failed: false,
        hasVisibleDetail: false,
        hasLeadCut: true,
      }),
    ).toBe(true);

    // Slicing upTo r2 excludes rev2, so r2's pre-answer detail folds on that slice; including rev2 flags r2 so it stays whole.
    const upToR2 = messagesUpTo(all, 'r2')!;
    expect(flagged(highlightsByReply(upToR2).get('r2')?.highlights)).toBe(false);
    expect(flagged(highlightsByReply(all).get('r2')?.highlights)).toBe(true);
    expect(
      sharedReplyFolds({
        isAgent: true,
        passed: false,
        live: false,
        waiting: false,
        flagged: flagged(highlightsByReply(upToR2).get('r2')?.highlights),
        failed: false,
        hasVisibleDetail: true,
        hasLeadCut: false,
      }),
    ).toBe(true);
    expect(
      sharedReplyFolds({
        isAgent: true,
        passed: false,
        live: false,
        waiting: false,
        flagged: flagged(highlightsByReply(all).get('r2')?.highlights),
        failed: false,
        hasVisibleDetail: true,
        hasLeadCut: false,
      }),
    ).toBe(false);
  });
});

describe('leadCut', () => {
  const block = (top: number, bottom: number) => ({ top, bottom });

  it('does not fold an answer that fits, or nearly', () => {
    expect(leadCut([block(0, 100)], 100)).toBeUndefined();
    expect(leadCut([block(0, 250)], FOCUS_LEAD.max + FOCUS_LEAD.slack)).toBeUndefined();
  });

  it('cuts after the last block that ends within the opening', () => {
    expect(leadCut([block(0, 60), block(70, 150), block(160, 240), block(250, 600)], 600)).toEqual({ cut: 150, masked: false });
  });

  it('cuts at the most, faded, when the first blocks that fit are too short or none fits', () => {
    expect(leadCut([block(0, 40), block(50, 600)], 600)).toEqual({ cut: FOCUS_LEAD.max, masked: true });
    expect(leadCut([block(0, 600)], 600)).toEqual({ cut: FOCUS_LEAD.max, masked: true });
    expect(leadCut([], 600)).toEqual({ cut: FOCUS_LEAD.max, masked: true });
  });
});

describe('needsYou', () => {
  it('lists approvals, a browser handed over and the outbox while the team works, and nothing else', () => {
    const working = reply('r1', 'a1', [
      { type: 'approval', id: 'p1', status: 'pending', title: 'Run', kind: 'execute' } as unknown as MessagePart,
      { type: 'handover', id: 'h1', status: 'pending' } as unknown as MessagePart,
    ]);
    working.status = 'streaming';
    const sent = reply('r0', 'a2', [{ type: 'outbox', id: 'o1', status: 'pending' } as unknown as MessagePart]);
    const failed = reply('r2', 'a3', 'Oops', { status: 'error' });
    const items = needsYou({ messages: [user('u1'), sent, working, failed], running: true });
    expect(items.map((i) => [i.kind, i.anchor, i.agent])).toEqual([
      ['approval', 'approval-p1', 'a1'],
      ['handover', 'handover-h1', 'a1'],
      ['outbox', 'outbox-o1', 'a2'],
    ]);
  });

  it('adds, once the team stops, the questions and steps it waits on, a design to confirm, failed replies of the round and what the review flagged', () => {
    const asks = reply('r1', 'a1', 'Which one? [ASK_USER]', { asked: true });
    const steps = reply('r2', 'a2', [{ type: 'steps', id: 's1', steps: [{ text: 'Do it' }] } as unknown as MessagePart], { asked: true });
    const failed = reply('r3', 'a3', 'Oops', { status: 'error' });
    const plan = {
      id: 'plan1',
      author: { kind: 'system' },
      createdAt: ++n,
      parts: [],
      status: 'done',
      plan: { status: 'ready', awaitingConfirmation: true },
    } as unknown as ChatMessage;
    const rev = review('v1', {
      highlights: [
        { kind: 'note', note: 'Just so you know' },
        { kind: 'risk', note: 'This deletes data', messageId: 'r1', agentName: 'a1', quote: 'Which one' },
        { kind: 'decision', note: 'Pick one' },
      ],
    });
    const old = reply('r0', 'a3', 'Old failure', { status: 'error' });
    const items = needsYou({
      messages: [user('u0'), old, user('u1'), plan, asks, steps, failed, rev],
      pause: { askers: ['a1', 'a2'] },
      running: false,
    });
    expect(items).toEqual([
      { kind: 'question', anchor: 'ask-r1', agent: 'a1' },
      { kind: 'steps', anchor: 'ask-r2', agent: 'a2' },
      { kind: 'design', anchor: 'plan-plan1' },
      { kind: 'failed', anchor: 'msg-r3', agent: 'a3' },
      { kind: 'risk', anchor: 'review-v1', note: 'This deletes data', agent: 'a1', messageId: 'r1', quote: 'Which one' },
      { kind: 'decision', anchor: 'review-v1', note: 'Pick one' },
    ]);
  });

  it('lists team checks that hold the queue, by their card', () => {
    const held = {
      id: 'c1',
      author: { kind: 'system' },
      createdAt: ++n,
      parts: [],
      status: 'done',
      checks: { status: 'failed', outcomes: [{ status: 'failed' }] },
    } as unknown as ChatMessage;
    expect(needsYou({ messages: [user('u1'), reply('r1', 'a1', 'Done.'), held], running: false })).toEqual([
      { kind: 'checks', anchor: 'checks-c1' },
    ]);
    // While the team works, they wait their turn.
    expect(needsYou({ messages: [user('u1'), reply('r1', 'a1', 'Done.'), held], running: true })).toEqual([]);
    // Gone on without them: nothing holds.
    const skipped = { ...held, checks: { ...held.checks!, skippedAt: 5 } } as ChatMessage;
    expect(needsYou({ messages: [user('u1'), skipped], running: false })).toEqual([]);
  });

  it("marks the lead member's own items, which the digest names without @", () => {
    const lead = reply('r1', LEAD_SKILL_AGENT_ID, [{ type: 'approval', id: 'p1', status: 'pending' } as unknown as MessagePart]);
    lead.status = 'streaming';
    expect(waitingDecisions([user('u1'), lead])).toEqual([{ anchor: 'approval-p1', agent: 'Lead', handover: false, lead: true }]);
    expect(needsYou({ messages: [user('u1'), lead], running: true })).toEqual([
      { kind: 'approval', anchor: 'approval-p1', agent: 'Lead', lead: true },
    ]);
    const failed = reply('r2', LEAD_SKILL_AGENT_ID, 'Oops', { status: 'error' });
    expect(needsYou({ messages: [user('u1'), failed], running: false })).toEqual([
      { kind: 'failed', anchor: 'msg-r2', agent: 'Lead', lead: true },
    ]);
  });

  it('keeps a message that joined the discussion under way (steered or queued) in the round it joined, as the review reads it', () => {
    const steered = { ...user('u2', 'Also check C'), queued: true, steered: ['a2'] } as ChatMessage;
    const messages = [
      user('u1'),
      reply('r1', 'a1', 'Oops', { status: 'error' }),
      steered,
      reply('r2', 'a2', 'B works.'),
      reply('r3', 'a3', 'C works.'),
    ];
    expect(startsRound(user('u'))).toBe(true);
    expect(startsRound(steered)).toBe(false);
    expect(startsRound({ ...user('u3'), queued: true })).toBe(false);
    expect(startsRound(reply('r', 'a', 'x'))).toBe(false);
    expect(needsYou({ messages, running: false })).toEqual([{ kind: 'failed', anchor: 'msg-r1', agent: 'a1' }]);
    expect(
      roundDigest([user('u1'), reply('r1', 'a1', 'A works.'), steered, reply('r2', 'a2', 'B works.')]).lines.map((l) => l.agent),
    ).toEqual(['a1', 'a2']);
  });

  it('leaves out a review of an earlier round, and questions nobody waits on', () => {
    const rev = review('v0', { highlights: [{ kind: 'risk', note: 'Old risk' }] });
    const asked = reply('r1', 'a1', 'Which one? [ASK_USER]', { asked: true });
    expect(needsYou({ messages: [user('u0'), asked, rev, user('u1')], running: false })).toEqual([]);
  });
});

describe('firstSentence', () => {
  it('ends at a full stop followed by a space, or a Chinese one, not inside a number or a path', () => {
    expect(firstSentence('Version 1.2 works. The rest follows.')).toBe('Version 1.2 works.');
    expect(firstSentence('See src/web/focus.ts for it! More.')).toBe('See src/web/focus.ts for it!');
    expect(firstSentence('結論是 B。其餘的理由如下。')).toBe('結論是 B。');
    expect(firstSentence('Is it B? Yes.')).toBe('Is it B?');
  });

  it('does not end a sentence at an abbreviation, but does at a word that only looks like one', () => {
    expect(firstSentence('**Conclusion:** use e.g. Redis here. More.')).toBe('Conclusion: use e.g. Redis here.');
    expect(firstSentence('Pick B, i.e. the cache. Why: speed.')).toBe('Pick B, i.e. the cache.');
    expect(firstSentence('Redis vs. Memcached: Redis wins. Details.')).toBe('Redis vs. Memcached: Redis wins.');
    expect(firstSentence('The answer is no. It breaks.')).toBe('The answer is no.');
  });

  it('reads Markdown as plain words, and clips a long one', () => {
    expect(firstSentence('**Conclusion:** use B.')).toBe('Conclusion: use B.');
    // A heading is a title, not the first sentence; a reply of headings alone keeps it.
    expect(firstSentence('## Summary\n\nFixed the login bug in auth.ts. Then more.')).toBe('Fixed the login bug in auth.ts.');
    expect(firstSentence('## **Bold** heading')).toBe('Bold heading');
    const long = 'word '.repeat(100);
    const out = firstSentence(long);
    expect([...out].length).toBeLessThanOrEqual(DIGEST_LINE_CHARS);
    expect(out.endsWith('…')).toBe(true);
  });
});

describe('roundDigest', () => {
  it("gives each member's latest reply of the round by its first sentence, in the order of their latest replies", () => {
    const messages = [
      user('u0'),
      reply('r0', 'a1', 'Before the round.'),
      user('u1'),
      reply('r1', 'a1', [text('Checking.'), tool(), text('A is fine. Details follow.')]),
      reply('r2', 'a2', 'B is better. Because.'),
      reply('r3', 'a1', 'On second thought, B. Sorry.'),
      reply('r4', 'a3', '[PASS]', { passed: true }),
      reply('r5', 'a4', 'Broken', { status: 'error' }),
      reply('r6', 'a5', 'Still writing', { status: 'streaming' }),
    ];
    expect(roundDigest(messages)).toEqual({
      lines: [
        { messageId: 'r2', agent: 'a2', lead: false, text: 'B is better.' },
        { messageId: 'r3', agent: 'a1', lead: false, text: 'On second thought, B.' },
      ],
    });
  });

  it("takes the review summary from the lead agent's review only, never from the last reply", () => {
    const messages = [user('u1'), reply('r1', 'a1', 'A.'), reply('r2', LEAD_SKILL_AGENT_ID, 'Lead says C.'), review('v1')];
    const d = roundDigest(messages);
    expect(d.review).toEqual({ id: 'v1', summary: 'The team agrees on B.' });
    expect(d.lines.at(-1)).toMatchObject({ agent: 'Lead', lead: true });
    expect(roundDigest([user('u1'), reply('r1', 'a1', 'A.')]).review).toBeUndefined();
    expect(roundDigest([user('u1'), reply('r1', 'a1', 'A.'), review('v1', { summary: '  ' })]).review).toBeUndefined();
    expect(roundDigest([review('v0'), user('u1'), reply('r1', 'a1', 'A.')]).review).toBeUndefined();
  });

  it("finds a reply's answer as Markdown", () => {
    expect(answerText(reply('r', 'a', [text('Look.'), tool(), text('Answer.')]))).toBe('Answer.');
    expect(answerText(reply('r', 'a', [tool()]))).toBe('');
  });
});

describe("the digest's review note", () => {
  it('says the round was skipped or failed when its last review is, and nothing of a review stopped or ready', () => {
    const base = [user('u1'), reply('r1', 'a1', 'A.'), reply('r2', 'a2', 'B.')];
    expect(roundDigest([...base, review('v1', { status: 'skipped' })]).reviewNote).toBe('skipped');
    expect(roundDigest([...base, review('v1', { status: 'failed' })]).reviewNote).toBe('failed');
    expect(roundDigest([...base, { ...review('v1', { status: 'reviewing' }), status: 'aborted' }]).reviewNote).toBeUndefined();
    expect(roundDigest([...base, review('v1')]).reviewNote).toBeUndefined();
    // Reviewed again: the ready review is the round's.
    expect(roundDigest([...base, review('v1', { status: 'failed' }), review('v2')])).toMatchObject({ review: { id: 'v2' } });
    // A review of an earlier round says nothing of this one.
    expect(roundDigest([...base, review('v1', { status: 'failed' }), user('u2'), reply('r3', 'a1', 'C.')]).reviewNote).toBeUndefined();
  });
});

describe('where the list counts as at its end for reading', () => {
  it("at its end, or still where it stopped at the digest for the round's review when that is the latest message", () => {
    const base = { distance: 300, slack: 8, scrollTop: 884, lastId: 'v1' };
    expect(atReadingEnd({ ...base, distance: 4 })).toBe(true);
    expect(atReadingEnd(base)).toBe(false);
    expect(atReadingEnd({ ...base, landedId: 'v1', landing: 884 })).toBe(true);
    // A browser's rounding, but not a scroll of the reader's.
    expect(atReadingEnd({ ...base, scrollTop: 885, landedId: 'v1', landing: 884 })).toBe(true);
    expect(atReadingEnd({ ...base, scrollTop: 600, landedId: 'v1', landing: 884 })).toBe(false);
    // Where the digest is now, not where it was: the line where the reader left off came in above it.
    expect(atReadingEnd({ ...base, scrollTop: 884, landedId: 'v1', landing: 927 })).toBe(false);
    // Another message came since it stopped there; or the digest no longer needs a stop (it fits at the end).
    expect(atReadingEnd({ ...base, lastId: 'r9', landedId: 'v1', landing: 884 })).toBe(false);
    expect(atReadingEnd({ ...base, landedId: 'v1' })).toBe(false);
  });
});

describe('when the list stops at the digest', () => {
  it('once for each review, and again for the same card reviewed again', () => {
    // The chat opens, or the round settles: it stops.
    let s = landingStep(undefined, 'v1');
    expect(s).toEqual({ decided: 'v1', land: true });
    // Resized afterwards (a reply unfolded, the window turned): not again.
    s = landingStep(s.decided, 'v1');
    expect(s).toEqual({ decided: 'v1', land: false });
    // Review again: the card is written again, then done.
    s = landingStep(s.decided, undefined, 'v1');
    expect(s).toEqual({ decided: undefined, land: false });
    expect(landingStep(s.decided, 'v1')).toEqual({ decided: 'v1', land: true });
    // A new round's review, written and then done.
    expect(landingStep('v1', undefined, 'v2')).toEqual({ decided: 'v1', land: false });
    expect(landingStep('v1', 'v2')).toEqual({ decided: 'v2', land: true });
  });

  it('not again when a run adds nothing, or a check command was tried, with the same review still last', () => {
    // Running meanwhile: no review settles the round, and none is written.
    let s = landingStep('v1', undefined);
    expect(s).toEqual({ decided: 'v1', land: false });
    s = landingStep(s.decided, 'v1');
    expect(s).toEqual({ decided: 'v1', land: false });
  });
});

describe('the message a chat is read up to now', () => {
  it('the one kept, or the finished one before it while it is written again', () => {
    const card = review('v1', { status: 'reviewing' });
    const messages = [user('u1'), reply('r1', 'a1', 'A.'), reply('r2', 'a2', 'B.'), { ...card, status: 'streaming' as const }];
    expect(readUpToNow(messages, 'v1')).toBe('r2');
    expect(readUpToNow(messages, 'r1')).toBe('r1');
    // Done again: kept as it was.
    expect(readUpToNow([...messages.slice(0, 3), review('v1')], 'v1')).toBe('v1');
    // Unknown, or nothing kept yet.
    expect(readUpToNow(messages, 'gone')).toBe('gone');
    expect(readUpToNow(messages, '')).toBe('');
    expect(readUpToNow(messages, undefined)).toBeUndefined();
    // Nothing finished before it.
    expect(readUpToNow([{ ...card, status: 'streaming' as const }], 'v1')).toBe('');
    // A read position stepped back counts the review as new: what it says has not been read.
    expect(revisitSince([...messages.slice(0, 3), review('v1')], readUpToNow(messages, 'v1'))?.reviewed).toBe(true);
  });
});

describe('where the list stops at the digest', () => {
  it('stops at its top, the margin above it, when the end would scroll it out of view', () => {
    // The digest at 900 in a list 2,000 high shown 600 at a time: the end (1,400) is past it.
    expect(digestLanding({ digestTop: 900, scrollHeight: 2000, clientHeight: 600, margin: 16 })).toBe(884);
    // The end shows it whole (1,400 + 600 > 1,500): the list goes to its end.
    expect(digestLanding({ digestTop: 1500, scrollHeight: 2000, clientHeight: 600, margin: 16 })).toBeUndefined();
    // At the list's top: never above it.
    expect(digestLanding({ digestTop: 8, scrollHeight: 2000, clientHeight: 600, margin: 16 })).toBe(0);
  });

  it('for a settled round that ends with a review under the digest, in focus reading', () => {
    const ended = [user('u1'), reply('r1', 'a1', 'A.'), review('v1')];
    expect(landingReview(ended, { focus: true, running: false })).toBe('v1');
    expect(landingReview([...ended.slice(0, 2), review('v1', { status: 'failed' })], { focus: true, running: false })).toBe('v1');
    expect(landingReview(ended, { focus: false, running: false })).toBeUndefined();
    expect(landingReview(ended, { focus: true, running: true })).toBeUndefined();
    // Still being written.
    expect(
      landingReview([...ended.slice(0, 2), { ...review('v1', { status: 'reviewing' }), status: 'streaming' }], {
        focus: true,
        running: false,
      }),
    ).toBeUndefined();
    // Not at the end: the digest is last.
    expect(landingReview([...ended, reply('r2', 'a1', 'B.')], { focus: true, running: false })).toBeUndefined();
  });
});

describe('asksForReview', () => {
  const at = { running: false, reviewed: false, leadReview: false, lines: 2 };
  it("asks for the lead member's review once the team stopped, with lines, no review and lead review off", () => {
    expect(asksForReview(at)).toBe(true);
  });
  it('never asks while the team works, without lines, with a review in the round or with lead review on', () => {
    expect(asksForReview({ ...at, running: true })).toBe(false);
    expect(asksForReview({ ...at, lines: 0 })).toBe(false);
    // The round was reviewed, and lead review was turned off since: the summary shows, no note.
    expect(asksForReview({ ...at, reviewed: true })).toBe(false);
    // Lead review on, its review skipped or still to come: nothing to turn on.
    expect(asksForReview({ ...at, leadReview: true })).toBe(false);
  });
});

describe('digestBefore', () => {
  it("puts the digest above the lead member's review that ends the list, ready, under way or failed", () => {
    expect(digestBefore([user('u1'), reply('r1', 'a1', 'A.'), review('v1')])).toBe('v1');
    expect(digestBefore([user('u1'), reply('r1', 'a1', 'A.'), review('v1', { status: 'reviewing' })])).toBe('v1');
    expect(digestBefore([user('u1'), reply('r1', 'a1', 'A.'), review('v1', { status: 'failed' })])).toBe('v1');
    // Several reviews at the end (one retried): above the first of them.
    expect(digestBefore([user('u1'), reply('r1', 'a1', 'A.'), review('v1', { status: 'failed' }), review('v2')])).toBe('v1');
  });

  it('leaves the digest after the last message when no review ends the list', () => {
    expect(digestBefore([])).toBeUndefined();
    expect(digestBefore([user('u1'), reply('r1', 'a1', 'A.')])).toBeUndefined();
    // Replies after the review (it asked a member to go on): the digest sums them up, after them.
    expect(digestBefore([user('u1'), reply('r1', 'a1', 'A.'), review('v1'), reply('r2', 'a1', 'Fixed.')])).toBeUndefined();
    // The user wrote after it: a new round.
    expect(digestBefore([user('u1'), reply('r1', 'a1', 'A.'), review('v1'), user('u2')])).toBeUndefined();
  });
});

describe('sharedRoundDigest & shared-page digest rules', () => {
  it('shows the shared digest only when the round has a review summary, a skipped/failed note, or 2+ member lines', () => {
    expect(sharedDigestShown({ hasReview: false, hasReviewNote: false, memberLines: 0 })).toBe(false);
    expect(sharedDigestShown({ hasReview: false, hasReviewNote: false, memberLines: 1 })).toBe(false);
    expect(sharedDigestShown({ hasReview: false, hasReviewNote: false, memberLines: 2 })).toBe(true);
    expect(sharedDigestShown({ hasReview: true, hasReviewNote: false, memberLines: 0 })).toBe(true);
    expect(sharedDigestShown({ hasReview: false, hasReviewNote: true, memberLines: 1 })).toBe(true);
  });

  it('never allows Needs you, the no-review Team settings hint, or audio actions on shared pages', () => {
    for (const hasReview of [false, true]) {
      for (const hasReviewNote of [false, true]) {
        for (const memberLines of [0, 1, 2, 3]) {
          const facts = { hasReview, hasReviewNote, memberLines };
          expect(sharedDigestPartShown('needs', facts)).toBe(false);
          expect(sharedDigestPartShown('noReviewHint', facts)).toBe(false);
          expect(sharedDigestPartShown('audioActions', facts)).toBe(false);
          expect(sharedDigestPartShown('reviewSummary', facts)).toBe(hasReview);
          expect(sharedDigestPartShown('reviewNote', facts)).toBe(!hasReview && hasReviewNote);
          expect(sharedDigestPartShown('memberLines', facts)).toBe(memberLines >= 2);
        }
      }
    }
    expect(sharedDigestBeforeReview(false, true)).toBe(false);
    expect(sharedDigestBeforeReview(true, false)).toBe(false);
    expect(sharedDigestBeforeReview(true, true)).toBe(true);
  });

  it('builds the shared digest from the shared range only, honoring upTo slices and trailing review placement', () => {
    const r1 = reply('r1', 'a1', 'Conclusion A. More details.');
    const r2 = reply('r2', 'a2', 'Conclusion B. More details.');
    const rev1 = review('v1', { summary: 'Both agree on A+B.' });
    const askOnly = reply('r3', 'a1', 'Which one? [ASK_USER]', { asked: true });
    const failOnly = reply('r4', 'a1', 'Boom', { status: 'error' });

    // Single member without review (even when asking or failed): no shared digest.
    expect(sharedRoundDigest([user('u1'), r1])).toBeUndefined();
    expect(sharedRoundDigest([user('u1'), askOnly])).toBeUndefined();
    expect(sharedRoundDigest([user('u1'), failOnly])).toBeUndefined();

    // Two members without lead review: member lines only, appended at end (no beforeReviewId).
    expect(sharedRoundDigest([user('u1'), r1, r2])).toEqual({
      lines: [
        { messageId: 'r1', agent: 'a1', lead: false, text: 'Conclusion A.' },
        { messageId: 'r2', agent: 'a2', lead: false, text: 'Conclusion B.' },
      ],
    });

    // Single member with ready lead review: review summary only, placed before the review card.
    expect(sharedRoundDigest([user('u1'), r1, rev1])).toEqual({
      review: { id: 'v1', summary: 'Both agree on A+B.' },
      lines: [],
      beforeReviewId: 'v1',
    });

    // Two members with ready lead review: summary + member lines, placed before the review card.
    expect(sharedRoundDigest([user('u1'), r1, r2, rev1])).toEqual({
      review: { id: 'v1', summary: 'Both agree on A+B.' },
      lines: [
        { messageId: 'r1', agent: 'a1', lead: false, text: 'Conclusion A.' },
        { messageId: 'r2', agent: 'a2', lead: false, text: 'Conclusion B.' },
      ],
      beforeReviewId: 'v1',
    });

    // Skipped / failed review note without ready summary.
    expect(sharedRoundDigest([user('u1'), r1, r2, review('v2', { status: 'skipped' })])).toEqual({
      reviewNote: 'skipped',
      lines: [
        { messageId: 'r1', agent: 'a1', lead: false, text: 'Conclusion A.' },
        { messageId: 'r2', agent: 'a2', lead: false, text: 'Conclusion B.' },
      ],
      beforeReviewId: 'v2',
    });

    // upTo slicing: Round 1 (2 members + review) followed by Round 2 (1 member asking).
    const all = [user('u1'), r1, r2, rev1, user('u2'), askOnly];
    expect(sharedRoundDigest(all)).toBeUndefined();
    expect(sharedRoundDigest(messagesUpTo(all, 'r1')!)).toBeUndefined();
    expect(sharedRoundDigest(messagesUpTo(all, 'r2')!)).toEqual({
      lines: [
        { messageId: 'r1', agent: 'a1', lead: false, text: 'Conclusion A.' },
        { messageId: 'r2', agent: 'a2', lead: false, text: 'Conclusion B.' },
      ],
    });
    expect(sharedRoundDigest(messagesUpTo(all, 'v1')!)).toEqual({
      review: { id: 'v1', summary: 'Both agree on A+B.' },
      lines: [
        { messageId: 'r1', agent: 'a1', lead: false, text: 'Conclusion A.' },
        { messageId: 'r2', agent: 'a2', lead: false, text: 'Conclusion B.' },
      ],
      beforeReviewId: 'v1',
    });
  });
});

describe('read positions', () => {
  it('reads only valid positions', () => {
    expect(readPositions(null)).toEqual({});
    expect(readPositions('not json')).toEqual({});
    expect(readPositions('[1]')).toEqual({});
    expect(readPositions(JSON.stringify({ c1: { id: 'm1', at: 5 }, c2: { id: '', at: 1 }, c3: { id: 'm', at: 'x' }, c4: null }))).toEqual({
      c1: { id: 'm1', at: 5 },
    });
  });

  it('keeps the chats read most recently', () => {
    let map = {};
    for (let i = 0; i < READ_LIMIT + 5; i++) map = withReadPosition(map, `c${i}`, `m${i}`, i);
    expect(Object.keys(map)).toHaveLength(READ_LIMIT);
    expect(map).not.toHaveProperty('c0');
    expect(map).toHaveProperty(`c${READ_LIMIT + 4}`);
    expect(withReadPosition({ a: { id: 'x', at: 1 } }, 'a', 'y', 2)).toEqual({ a: { id: 'y', at: 2 } });
  });

  it('counts the chat as read only in front, at the end of the list, and forward', () => {
    expect(recordsRead({ visible: true, atEnd: true, newer: true })).toBe(true);
    expect(recordsRead({ visible: false, atEnd: true, newer: true })).toBe(false);
    expect(recordsRead({ visible: true, atEnd: false, newer: true })).toBe(false);
    expect(recordsRead({ visible: true, atEnd: true, newer: false })).toBe(false);
  });
});

describe('revisitSince', () => {
  const messages = [
    user('u1'),
    reply('r1', 'a1', 'One.'),
    user('u2'),
    reply('r2', 'a1', 'Two.'),
    reply('r3', 'a2', '[PASS]', { passed: true }),
    reply('r4', LEAD_SKILL_AGENT_ID, 'Lead.'),
    reply('r5', 'a1', 'Three.'),
  ];

  it('says how many replies came since, from whom (each once), and whether the review is in', () => {
    expect(revisitSince(messages, 'r1')).toEqual({
      afterId: 'r1',
      replies: 3,
      members: [
        { name: 'a1', lead: false },
        { name: 'Lead', lead: true },
      ],
      reviewed: false,
    });
    expect(revisitSince([...messages, review('v1')], 'r5')).toEqual({ afterId: 'r5', replies: 0, members: [], reviewed: true });
  });

  it('says nothing when nothing came, or the position is unknown or gone', () => {
    expect(revisitSince(messages, 'r5')).toBeUndefined();
    expect(revisitSince(messages, undefined)).toBeUndefined();
    expect(revisitSince(messages, 'gone')).toBeUndefined();
    expect(revisitSince([...messages, user('u3')], 'r5')).toBeUndefined();
  });
});
