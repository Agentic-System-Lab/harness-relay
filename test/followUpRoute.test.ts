import { describe, expect, it } from 'vitest';
import { asksTeam, type FollowUpSource } from '../src/shared/followUp';
import type { AgentConfig, ChatMessage, MessagePart } from '../src/shared/types';
import { answeredAfter, failedRound, memberStates, waitingDecisions } from '../src/web/chat';
import { decisionReminder, followUpRoute } from '../src/web/followUpRoute';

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
    expect(route([reply('r1', claude)])).toEqual({ to: 'member', name: 'Claude', send: 'r1' });
    // Several replies of the same member: their latest one.
    expect(route([reply('r1', claude), reply('r2', claude)])).toEqual({ to: 'member', name: 'Claude', send: 'r2' });
  });

  it('asks the whole team when the user says so, keeping the member to go back to', () => {
    expect(route([reply('r1', claude)], { choice: 'team' })).toEqual({ to: 'team', send: 'team', back: { id: 'r1', name: 'Claude' } });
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
    expect(route(both, { inferred: both[1] })).toEqual({ to: 'member', name: 'Codex' });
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
    expect(route([reply('r1', claude)], { team: true })).toEqual({ to: 'team', back: { id: 'r1', name: 'Claude' } });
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
  });
});
