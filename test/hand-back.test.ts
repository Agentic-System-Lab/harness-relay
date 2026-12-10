import { describe, expect, it } from 'vitest';
import {
  handBackNote,
  handBackOf,
  handBackReason,
  handedBack,
  pendingJobHandBack,
  relayMade,
  withoutHandBack,
} from '../src/shared/handBack';
import type { ChatMessage, HandBackReason } from '../src/shared/types';

const message = (kind: 'user' | 'agent' | 'system', more: Partial<ChatMessage> = {}, handBack?: string): ChatMessage => ({
  id: `${kind}-${Math.random().toString(36).slice(2)}`,
  author: kind === 'agent' ? { kind, agentId: 'a1' } : { kind },
  createdAt: 0,
  parts: [{ type: 'text', text: kind, ...(handBack ? { handBack: handBack as HandBackReason } : {}) }],
  status: 'done',
  ...more,
});
const limit = (reason: HandBackReason = 'relay') => message('system', {}, reason);
const note = () => message('system');

describe('handBackOf', () => {
  it("reads the reason only from a note of Relay's own, and only a reason it knows", () => {
    expect(handBackOf(limit('relay'))).toBe('relay');
    expect(handBackOf(limit('job-wakes'))).toBe('job-wakes');
    expect(handBackOf(limit('checks'))).toBe('checks');
    expect(handBackOf(limit('task-wakes'))).toBe('task-wakes');
    expect(handBackOf(note())).toBeUndefined();
    // Nobody else's message hands the chat back, whatever its parts say.
    expect(handBackOf(message('agent', {}, 'relay'))).toBeUndefined();
    expect(handBackOf(message('user', {}, 'relay'))).toBeUndefined();
    expect(handBackOf(message('system', {}, 'rounds'))).toBeUndefined();
  });
});

describe('handBackNote', () => {
  it('is the note while nothing came after it but notes of Relay’s', () => {
    const back = limit();
    expect(handBackNote([message('user'), message('agent'), back])).toBe(back);
    expect(handBackNote([message('user'), message('agent'), back, note(), note()])).toBe(back);
    expect(handedBack([back])).toBe(true);
  });

  it('ends with any message or reply after it: the user’s, an automation’s, a job’s, a project’s, an agent’s', () => {
    for (const after of [
      message('user'),
      message('user', { scheduled: true }),
      message('user', { eventSource: 'job' }),
      message('user', { taskWake: { attempt: 1, of: 3 } }),
      message('user', { taskWake: { byUser: true } }),
      message('agent'),
      message('agent', { status: 'aborted' }),
    ]) {
      expect(handBackNote([message('agent'), limit(), note(), after])).toBeUndefined();
    }
    expect(handedBack([])).toBe(false);
    expect(handedBack([message('user'), message('agent'), note()])).toBe(false);
  });

  it('is the latest one when the chat was handed back again', () => {
    const first = limit('relay');
    const second = limit('job-wakes');
    expect(handBackNote([first, message('agent'), second])).toBe(second);
    expect(handBackReason([first, message('agent'), second, note()])).toBe('job-wakes');
  });

  it('reads the active reason through handBackReason, taking the first valid handBack part on the latest note', () => {
    const multi: ChatMessage = {
      id: 'multi',
      author: { kind: 'system' },
      createdAt: 0,
      parts: [
        { type: 'text', text: 'first', handBack: 'task-wakes' },
        { type: 'text', text: 'second', handBack: 'relay' },
      ],
      status: 'done',
    };
    expect(handBackReason([message('agent'), limit('relay'), multi, note()])).toBe('task-wakes');
    expect(handBackReason([multi, message('user')])).toBeUndefined();
    expect(handBackReason([])).toBeUndefined();
  });
});

describe('relayMade', () => {
  it("is what Harness Relay sends by itself, which waits while the chat is handed back; never the user's nor their automation's", () => {
    const sent = (more: Partial<ChatMessage>) => relayMade(message('user', more));
    expect(sent({ eventSource: 'job' })).toBe(true);
    expect(sent({ autoFix: { attempt: 1, of: 3 } })).toBe(true);
    expect(sent({ taskWake: { attempt: 1, of: 3 } })).toBe(true);
    expect(sent({ suggested: true })).toBe(true);
    expect(sent({})).toBe(false);
    expect(sent({ scheduled: true })).toBe(false);
    expect(sent({ taskWake: { byUser: true } })).toBe(false);
  });
});

describe('withoutHandBack', () => {
  it('keeps the note as it reads, only without its mark, and leaves its other parts and the message itself alone', () => {
    const note = limit('checks');
    const settled = withoutHandBack(note);
    expect(settled.parts).toEqual([{ type: 'text', text: 'system' }]);
    expect(handBackOf(settled)).toBeUndefined();
    expect(handedBack([message('agent'), settled])).toBe(false);
    expect(handBackOf(note)).toBe('checks');
    expect(withoutHandBack(message('system')).parts).toEqual(message('system').parts);
  });
});

describe('pendingJobHandBack', () => {
  const at = (o: Partial<Parameters<typeof pendingJobHandBack>[0]>) =>
    pendingJobHandBack({ closing: false, stopped: false, handedBack: false, wakes: 10, limit: 10, ...o });
  it('hands the chat back at the run’s end while the jobs’ wakes are still at the limit', () => {
    expect(at({})).toBe('write');
    expect(at({ wakes: 11 })).toBe('write');
  });
  it('keeps it while Harness Relay stops, whatever else holds, for the run it carries on after the restart', () => {
    for (const stopped of [false, true])
      for (const handedBack of [false, true]) expect(at({ closing: true, stopped, handedBack, wakes: 0 })).toBe('keep');
  });
  it('drops it when the user stopped the run, spoke since (the count started again), or the chat is handed back already', () => {
    expect(at({ stopped: true })).toBe('drop');
    expect(at({ wakes: 0 })).toBe('drop');
    expect(at({ wakes: 9 })).toBe('drop');
    expect(at({ handedBack: true })).toBe('drop');
  });
});
