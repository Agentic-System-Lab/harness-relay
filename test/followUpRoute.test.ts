import { describe, expect, it } from 'vitest';
import { asksTeam, type FollowUpSource } from '../src/shared/followUp';
import { STOP_HELD, type AgentConfig, type ChatMessage, type MessagePart } from '../src/shared/types';
import {
  answeredAfter,
  failedRound,
  memberStates,
  statusAside,
  statusEdges,
  statusLead,
  statusMove,
  statusScroll,
  statusTail,
  waitingDecisions,
} from '../src/web/chat';
import { ApiError } from '../src/web/api';
import { decisionReminder, followUpRoute, sendsAgainPlain } from '../src/web/followUpRoute';

const claude: AgentConfig = { id: 'claude', name: 'Claude', role: '', provider: 'claude' };
const codex: AgentConfig = { id: 'codex', name: 'Codex', role: '', provider: 'codex' };
const reply = (id: string, agent: AgentConfig): FollowUpSource => ({ id, agent, text: `${agent.name} said it` });

describe('who answers a follow-up, before it is sent', () => {
  const route = (
    sources: FollowUpSource[],
    o: { choice?: string; choiceName?: string; mention?: boolean; inferred?: FollowUpSource; team?: boolean } = {},
  ) =>
    followUpRoute({
      sources,
      choice: o.choice,
      choiceName: o.choiceName,
      explicitMention: Boolean(o.mention),
      asksTeam: o.team,
      infer: () => o.inferred,
    });

  it('goes to the member who answered the last question alone, and says so', () => {
    expect(route([reply('r1', claude)])).toEqual({ to: 'member', name: 'Claude', agentId: 'claude', send: 'r1' });
    // Several replies of the same member: their latest one.
    expect(route([reply('r1', claude), reply('r2', claude)])).toEqual({ to: 'member', name: 'Claude', agentId: 'claude', send: 'r2' });
  });

  it('asks the whole team when the user says so, keeping the member to go back to', () => {
    expect(route([reply('r1', claude)], { choice: 'team' })).toEqual({
      to: 'team',
      send: 'team',
      back: { id: 'r1', name: 'Claude', agentId: 'claude' },
    });
    // Several members answered: nobody to go back to.
    expect(route([reply('r1', claude), reply('r2', codex)], { choice: 'team' })).toEqual({ to: 'team', send: 'team' });
  });

  it('follows up on the reply the user picked (its Follow up), whoever answered last', () => {
    expect(route([reply('r1', claude), reply('r2', codex)], { choice: 'r1', choiceName: 'Claude' })).toEqual({
      to: 'member',
      name: 'Claude',
      send: 'r1',
    });
  });

  it('with several members in the last answer, the team answers unless the words point back to one of them', () => {
    const both = [reply('r1', claude), reply('r2', codex)];
    expect(route(both)).toEqual({ to: 'team' });
    // Inferred: shown, and left to the server, which infers the same from the same replies.
    expect(route(both, { inferred: both[1] })).toEqual({ to: 'member', name: 'Codex', agentId: 'codex' });
  });

  it('goes to the team when the words ask the whole team or start a new task, though one member answered alone', () => {
    for (const text of [
      '大家怎麼看？',
      'Everyone, what do you think?',
      'Can you both check it?',
      '另外幫我新增一頁',
      'Now implement the fix',
    ]) {
      expect(asksTeam(text), text).toBe(true);
    }
    for (const text of ['What about the second point?', '剛才說的那個錯誤是什麼？', 'Why?']) expect(asksTeam(text), text).toBe(false);
    // Left to the server, which decides the same from the same words; the member stays one click away.
    expect(route([reply('r1', claude)], { team: true })).toEqual({ to: 'team', back: { id: 'r1', name: 'Claude', agentId: 'claude' } });
    // A reply the user picked still wins.
    expect(route([reply('r1', claude)], { team: true, choice: 'r1', choiceName: 'Claude' })).toEqual({
      to: 'member',
      name: 'Claude',
      send: 'r1',
    });
  });

  it('says nothing while the message @mentions someone, or with nothing to follow up on', () => {
    expect(route([reply('r1', claude)], { mention: true })).toBeUndefined();
    expect(route([])).toBeUndefined();
  });
});

describe('a message refused as it was sent', () => {
  it("goes again as an ordinary message only when it followed up on the last answer by default and the team got busy, never after the user's Stop", () => {
    const busy = new ApiError('busy', 409);
    expect(sendsAgainPlain(busy, 'reply-1', false, false)).toBe(true);
    // A reply the user picked, skills, the team, no follow-up at all, or another refusal: the box keeps it.
    expect(sendsAgainPlain(busy, 'reply-1', true, false)).toBe(false);
    expect(sendsAgainPlain(busy, 'reply-1', false, true)).toBe(false);
    expect(sendsAgainPlain(busy, 'team', false, false)).toBe(false);
    expect(sendsAgainPlain(busy, undefined, false, false)).toBe(false);
    expect(sendsAgainPlain(new ApiError('nope', 404), 'reply-1', false, false)).toBe(false);
    expect(sendsAgainPlain(new Error('offline'), 'reply-1', false, false)).toBe(false);
    // The user pressed Stop while it was on its way: theirs to send again, never sent again by itself.
    expect(sendsAgainPlain(new ApiError('You pressed Stop after this', 409, STOP_HELD), 'reply-1', false, false)).toBe(false);
  });
});

describe('the reminder of the cards waiting for the user', () => {
  it('shows in full while the box is idle, as a count while it is used, and not at all with none', () => {
    expect(decisionReminder(1, { focused: false, draft: false })).toBe('full');
    expect(decisionReminder(2, { focused: true, draft: false })).toBe('count');
    expect(decisionReminder(1, { focused: false, draft: true })).toBe('count');
    expect(decisionReminder(0, { focused: false, draft: false })).toBeUndefined();
  });

  const message = (id: string, parts: MessagePart[], status: ChatMessage['status'] = 'done'): ChatMessage =>
    ({ id, author: { kind: 'agent', agentId: 'claude' }, agentName: 'Claude', parts, status, createdAt: 0 }) as ChatMessage;

  it('finds approvals of running turns first, then what waits in the outbox after its turn too', () => {
    const approval = { type: 'approval', id: 'a1', status: 'pending' } as unknown as MessagePart;
    const reviewing = { type: 'approval', id: 'a2', status: 'pending', review: { status: 'reviewing' } } as unknown as MessagePart;
    const handover = { type: 'handover', id: 'h1', status: 'pending' } as unknown as MessagePart;
    const outbox = { type: 'outbox', id: 'o1', status: 'pending' } as unknown as MessagePart;
    const sent = { type: 'outbox', id: 'o2', status: 'sent' } as unknown as MessagePart;
    const found = waitingDecisions([
      message('m1', [outbox, sent]),
      message('m2', [approval, reviewing, handover], 'streaming'),
      // A finished turn's approval waits for nobody.
      message('m3', [{ ...approval, id: 'a3' } as MessagePart]),
    ]);
    expect(found.map((d) => d.anchor)).toEqual(['approval-a1', 'handover-h1', 'outbox-o1']);
    expect(found.find((d) => d.anchor === 'handover-h1')?.handover).toBe(true);
  });
});

describe('who answered a team design', () => {
  const msg = (id: string, kind: 'user' | 'agent' | 'system', name?: string, status: ChatMessage['status'] = 'done'): ChatMessage =>
    ({
      id,
      author: kind === 'agent' ? { kind, agentId: name } : { kind },
      ...(name ? { agentName: name } : {}),
      parts: [],
      status,
      createdAt: 0,
    }) as unknown as ChatMessage;

  it('lists the members after the design, each once, until the next question, and whether one still answers', () => {
    const messages = [
      msg('q1', 'user'),
      msg('plan', 'system'),
      msg('r1', 'agent', 'Claude'),
      msg('r2', 'agent', 'Codex', 'streaming'),
      msg('r3', 'agent', 'Claude'),
      msg('q2', 'user'),
      msg('r4', 'agent', 'Grok'),
    ];
    expect(answeredAfter(messages, 1)).toEqual({ names: ['Claude', 'Codex'], live: true });
    expect(answeredAfter([msg('plan', 'system')], 0)).toEqual({ names: [], live: false });
  });
});

describe("the team status row's members", () => {
  const msg = (id: string, kind: 'user' | 'agent', agentId?: string, status: ChatMessage['status'] = 'done'): ChatMessage =>
    ({ id, author: kind === 'agent' ? { kind, agentId } : { kind }, parts: [], status, createdAt: 0 }) as unknown as ChatMessage;

  it("says what each member does in this round, the failed one's reply named for Retry", () => {
    const messages = [msg('q0', 'user'), msg('old', 'agent', 'codex', 'error'), msg('q1', 'user'), msg('r1', 'agent', 'claude', 'error')];
    const states = memberStates(messages, [claude, codex], []);
    expect(states).toEqual([
      { agent: claude, state: 'error', messageId: 'r1' },
      // Codex failed in the round before: waiting in this one.
      { agent: codex, state: 'wait' },
    ]);
    expect(failedRound(states)).toBe(true);
    // At work, or done: no Retry to offer.
    const working = memberStates([...messages.slice(0, 3), msg('r2', 'agent', 'claude', 'streaming')], [claude, codex], ['codex']);
    expect(working.map((s) => s.state)).toEqual(['work', 'work']);
    expect(failedRound(memberStates([msg('q', 'user'), msg('r', 'agent', 'claude')], [claude], []))).toBe(false);
    // One stopped (the user's Stop) beside one that failed: stopped, not done.
    const stopped = memberStates(
      [msg('q', 'user'), msg('r1', 'agent', 'claude', 'error'), msg('r2', 'agent', 'codex', 'aborted')],
      [claude, codex],
      [],
    );
    expect(stopped.map((s) => s.state)).toEqual(['error', 'stopped']);
    // Cut off by Harness Relay stopping, not by the user: said apart.
    const cut = memberStates([msg('q', 'user'), { ...msg('r', 'agent', 'claude', 'aborted'), interrupted: true }], [claude], []);
    expect(cut.map((s) => s.state)).toEqual(['interrupted']);
  });

  it('brings the first member at work to the start of the row, else once the run is over the first that failed', () => {
    const of = (...states: ('wait' | 'work' | 'done' | 'error' | 'stopped')[]) => states.map((state) => ({ state }));
    expect(statusLead(of('done', 'work', 'wait'), true)).toBe(1);
    // Several at once (parallel): the first of them.
    expect(statusLead(of('done', 'work', 'work'), true)).toBe(1);
    // A member at work before one that failed in this round.
    expect(statusLead(of('error', 'done', 'work'), true)).toBe(2);
    // Between two turns: none, also after a member failed, and the row stays where it is.
    expect(statusLead(of('done', 'wait', 'wait'), true)).toBe(-1);
    expect(statusLead(of('error', 'done', 'wait'), true)).toBe(-1);
    // The run over: the first that failed, whose Retry is what is left to do.
    expect(statusLead(of('done', 'error', 'stopped', 'error'), false)).toBe(1);
    expect(statusLead(of('done', 'done'), false)).toBe(-1);
    expect(statusLead([], true)).toBe(-1);
  });

  it('scrolls the row to show its lead member first, after the faded edge, with room after the last when it needs it', () => {
    // Members that fit: nothing scrolls, whoever works.
    expect(statusScroll({ left: 200, end: 300, width: 300, inset: 24 })).toEqual({ scroll: 0, tail: 0 });
    // Too many: the first member at work, at the start; the row needs no room after its last.
    expect(statusScroll({ left: 0, end: 500, width: 300, inset: 24 })).toEqual({ scroll: 0, tail: 0 });
    // One in the middle: at the faded edge, the members after it filling the rest.
    expect(statusScroll({ left: 150, end: 500, width: 300, inset: 24 })).toEqual({ scroll: 126, tail: 0 });
    // The last one: it comes first too, with room after it (326 + 300 − 400).
    expect(statusScroll({ left: 350, end: 400, width: 300, inset: 24 })).toEqual({ scroll: 326, tail: 226 });
    // So close to the start that the faded edge would be before it: from the start.
    expect(statusScroll({ left: 10, end: 400, width: 300, inset: 24 })).toEqual({ scroll: 0, tail: 0 });
  });

  it('keeps room after the last member for where the row is, until it has glided away from there', () => {
    // What the lead needs, when the row is at its start or within reach.
    expect(statusTail(0, 0, 300, 500)).toBe(0);
    expect(statusTail(40, 100, 300, 500)).toBe(40);
    // Members narrower now (one done, a 300px row scrolled to 326 with its members ending at 400 before):
    // ending at 380, the row needs 246 to stay at 326 rather than be moved back by the browser.
    expect(statusTail(0, 326, 300, 380)).toBe(246);
    // A row at its start needs none, however short its members are now.
    expect(statusTail(0, 0, 300, 200)).toBe(0);
  });

  it('glides to a new member at work, keeps the same one first, and leaves a row the user scrolled', () => {
    const move = (o: Partial<Parameters<typeof statusMove>[0]>) =>
      statusMove({ lead: 'b', placed: 'a', scrolled: false, gliding: false, reducedMotion: false, ...o });
    expect(move({})).toBe('smooth');
    // The first member the row shows, or reduced motion: there at once.
    expect(move({ placed: undefined })).toBe('instant');
    expect(move({ reducedMotion: true })).toBe('instant');
    // A new member at work even when the user had scrolled the row.
    expect(move({ scrolled: true })).toBe('smooth');
    // The same member as widths change: kept first, unless the user scrolled the row since.
    expect(move({ placed: 'b' })).toBe('instant');
    expect(move({ placed: 'b', scrolled: true })).toBe('keep');
    // Still on its way there: it glides on (at once for reduced motion) rather than jumping to the end.
    expect(move({ placed: 'b', gliding: true })).toBe('smooth');
    expect(move({ placed: 'b', gliding: true, reducedMotion: true })).toBe('instant');
    expect(move({ placed: 'b', gliding: true, scrolled: true })).toBe('keep');
    // Nobody at work (between two turns): the row stays.
    expect(move({ lead: undefined })).toBe('keep');
  });

  it('steps a pixel aside before a scroll Chromium would drop: back to where the page saw the row while it glides', () => {
    // Gliding from 0 towards 165, asked back to 0 before the page saw it move: one pixel towards the glide.
    expect(statusAside({ left: 0, seen: 0, glide: 165, max: 179 })).toBe(1);
    // Gliding back towards the start, asked for where it began: towards the glide, or the other way at its end.
    expect(statusAside({ left: 120, seen: 120, glide: 0, max: 179 })).toBe(119);
    expect(statusAside({ left: 179, seen: 179, glide: 300, max: 179 })).toBe(178);
    // No room either way: the row cannot scroll, and the browser has stopped any glide.
    expect(statusAside({ left: 0, seen: 0, glide: 40, max: 0 })).toBeUndefined();
    // No glide of its own, somewhere else than the page saw it, or seen at the end of its glide: the scroll as it is.
    expect(statusAside({ left: 0, seen: 0, glide: undefined, max: 179 })).toBeUndefined();
    expect(statusAside({ left: 0, seen: 17, glide: 165, max: 179 })).toBeUndefined();
    expect(statusAside({ left: 165, seen: 165, glide: 165, max: 179 })).toBeUndefined();
    // Within a pixel (fractional scroll positions) counts as the same place.
    expect(statusAside({ left: 0, seen: 0.4, glide: 165, max: 179 })).toBe(1);
  });

  it('fades the edges that hide members, not the room after the last one', () => {
    expect(statusEdges({ scroll: 0, width: 300, end: 300 })).toEqual([]);
    expect(statusEdges({ scroll: 0, width: 300, end: 500 })).toEqual(['end']);
    expect(statusEdges({ scroll: 126, width: 300, end: 500 })).toEqual(['start', 'end']);
    // At the end of the members, or scrolled into the room after them.
    expect(statusEdges({ scroll: 200, width: 300, end: 500 })).toEqual(['start']);
    expect(statusEdges({ scroll: 326, width: 300, end: 400 })).toEqual(['start']);
    // Within a pixel of either end (fractional scroll positions): not faded.
    expect(statusEdges({ scroll: 0.5, width: 300, end: 300.5 })).toEqual([]);
  });
});
