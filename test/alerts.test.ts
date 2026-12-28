import { beforeEach, describe, expect, it } from 'vitest';
import {
  AlertWatcher,
  PRESENT_MS,
  alertPayload,
  projectAdjustmentPayload,
  projectBriefPayload,
  pushTtlS,
  suggestionPayload,
  testPayload,
} from '../src/server/alerts';
import { CONFIG } from '../src/server/config';
import { openDatabase } from '../src/server/db';
import { PushService, type PushRequest, type PushSubscriptionRecord } from '../src/server/push';
import type { AlertPayload, AlertPrefs, Conversation, ConversationSummary, Suggestion } from '../src/shared/types';

const summary = (id: string, s: Partial<ConversationSummary> = {}): ConversationSummary => ({
  id,
  title: `Chat ${id}`,
  createdAt: 0,
  updatedAt: 0,
  agents: [{ name: 'Claude', provider: 'claude' }],
  running: false,
  lastStatus: 'done',
  ...s,
});
/** A conversation whose run ended with the reply `reply`, and one running after the reply `reply`. */
const done = (id: string, reply: string) => summary(id, { lastReplyId: reply });
const busy = (id: string, reply?: string) => summary(id, { running: true, ...(reply ? { lastReplyId: reply } : {}) });

const conversation = (id: string): Conversation =>
  ({
    id,
    agents: [{ id: 'a1', name: 'Claude' }],
    messages: [
      {
        id: 'm1',
        author: { kind: 'agent', agentId: 'a1' },
        createdAt: 0,
        parts: [{ type: 'text', text: 'All tests pass.' }],
        status: 'done',
      },
    ],
  }) as unknown as Conversation;

/** A push service that records what was sent (as the payloads it carried, not encrypted). */
class RecordingPush extends PushService {
  readonly payloads: { endpoint: string; payload: AlertPayload; urgency?: string; ttl?: number }[] = [];
  /** A push service that does not answer for this endpoint (until each of `waiting` is called). */
  hanging?: { endpoint: string; waiting: (() => void)[] };
  override async push(sub: PushSubscriptionRecord, payload: AlertPayload, o: { urgency?: 'normal' | 'high'; ttl?: number } = {}) {
    if (this.hanging?.endpoint === sub.endpoint) await new Promise<void>((r) => this.hanging!.waiting.push(r));
    this.payloads.push({ endpoint: sub.endpoint, payload, urgency: o.urgency, ttl: o.ttl });
    return 'sent' as const;
  }
}

const key = (n: number) => ({
  p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, n)]).toString('base64url'),
  auth: Buffer.alloc(16, n).toString('base64url'),
});
const prefs: AlertPrefs = { done: true, needs: true, sound: true };
const PHONE = 'https://web.push.apple.com/phone';

describe('AlertWatcher', () => {
  let list: ConversationSummary[];
  let clock: number;
  let reads: number;
  let push: RecordingPush;
  let watcher: AlertWatcher;
  const sent = () => push.payloads.map((p) => [p.endpoint.slice(-5), p.payload.kind, p.payload.title]);
  /** A run of c1 that ends with a new reply, over two checks. */
  async function c1Replies(reply: string): Promise<void> {
    list = [busy('c1', 'm0'), done('c2', 'x')];
    await watcher.check();
    list = [done('c1', reply), done('c2', 'x')];
    await watcher.check();
  }

  beforeEach(() => {
    const db = openDatabase(':memory:');
    const at = Date.now();
    db.exec(
      `INSERT INTO auth_sessions (id, cookie_hash, key_hash, created_at, last_used_at) VALUES ('phone', '', '', ${at}, ${at}), ('laptop', '', '', ${at}, ${at})`,
    );
    push = new RecordingPush(db, async (_req: PushRequest) => ({ status: 201, text: '' }));
    clock = 1_000_000;
    reads = 0;
    list = [done('c1', 'm0'), done('c2', 'x')];
    watcher = new AlertWatcher({
      list: () => {
        reads++;
        return list;
      },
      get: conversation,
      push,
      now: () => clock,
    });
  });

  it('tells each browser that wants replies of new suggestions, holding them while one of its pages is in front', async () => {
    const made = (state: Suggestion['state']): Suggestion => ({
      id: `s-${state}`,
      topic: `Topic ${state}`,
      why: 'w',
      prompt: 'p',
      sources: [],
      state,
      createdAt: 1,
      read: false,
    });
    await watcher.announce([made('waiting')]);
    expect(sent()).toEqual([]);
    push.subscribe('phone', { endpoint: PHONE, keys: key(1) }, prefs, 'en');
    push.subscribe(
      'laptop',
      { endpoint: 'https://fcm.googleapis.com/laptop', keys: key(2) },
      { done: false, needs: true, sound: true },
      'en',
    );
    await watcher.announce([made('waiting'), made('explored')]);
    expect(push.payloads.map((p) => [p.endpoint.slice(-5), p.payload])).toEqual([
      [
        'phone',
        {
          title: '2 things to explore',
          body: 'Topic waiting\nTopic explored',
          tag: 'relay-suggestions',
          url: '/#/inbox',
          silent: false,
          kind: 'done',
        },
      ],
    ]);
    // A page of the phone in front: held, and dropped once the page polls (it tells the user itself).
    watcher.seen('phone', 'p1', true);
    await watcher.announce([made('explored')]);
    expect(push.payloads).toHaveLength(1);
    watcher.seen('phone', 'p1', false);
    await Promise.resolve();
    expect(push.payloads.at(-1)!.payload.title).toBe('Started exploring something for you');
    expect(suggestionPayload([made('waiting')], { lang: 'zh-TW', prefs: { done: true, needs: true, sound: false } })).toMatchObject({
      title: '有一個主題可以探索',
      silent: true,
    });
  });

  it('sends nothing while no browser has subscribed, and takes the states anew once one has', async () => {
    list = [busy('c1', 'm0'), done('c2', 'x')];
    await watcher.check();
    list = [done('c1', 'm1'), done('c2', 'x')];
    push.subscribe('phone', { endpoint: PHONE, keys: key(1) }, prefs, 'en');
    await watcher.check();
    expect(sent()).toEqual([]);
    await c1Replies('m2');
    expect(sent()).toEqual([['phone', 'done', 'Chat c1']]);
    expect(push.payloads[0]!.payload).toEqual({
      title: 'Chat c1',
      body: 'Claude finished replying\nAll tests pass.',
      tag: 'relay-c1',
      url: '/#/c/c1',
      silent: false,
      kind: 'done',
    });
  });

  it('tells each browser what it asked for, in its language and with its sound, urgently when it is needed', async () => {
    push.subscribe('phone', { endpoint: PHONE, keys: key(1) }, { done: false, needs: true, sound: false }, 'zh-TW');
    push.subscribe(
      'laptop',
      { endpoint: 'https://fcm.googleapis.com/laptop', keys: key(2) },
      { done: true, needs: false, sound: true },
      'en',
    );
    list = [busy('c1', 'm0'), done('c2', 'x')];
    await watcher.check();
    list = [done('c1', 'm1'), summary('c2', { confirmTeam: true, lastReplyId: 'x' })];
    await watcher.check();
    expect(sent()).toEqual([
      ['aptop', 'done', 'Chat c1'],
      ['phone', 'confirm', 'Chat c2'],
    ]);
    const phone = push.payloads.find((p) => p.endpoint.endsWith('phone'))!;
    expect(phone.payload).toMatchObject({ body: '首席成員設計好團隊了，等你確認', silent: true });
    expect(phone.urgency).toBe('high');
    // Kept for a browser that is offline: a need a day (the turn timeout's default), a reply six hours.
    expect(phone.ttl).toBe(24 * 60 * 60);
    expect(push.payloads.find((p) => p.endpoint.endsWith('laptop'))!.ttl).toBe(6 * 60 * 60);
  });

  it('reminds the browsers that want needs of one still waiting, as a reminder, never one with a page in front, nor once answered', async () => {
    push.subscribe('phone', { endpoint: PHONE, keys: key(1) }, prefs, 'en');
    push.subscribe(
      'laptop',
      { endpoint: 'https://fcm.googleapis.com/laptop', keys: key(2) },
      { done: true, needs: false, sound: true },
      'en',
    );
    // The question was asked a while ago (and pushed then): the reminder goes again, to the phone alone.
    list = [summary('c1', { asking: true, lastReplyId: 'm0' }), done('c2', 'x')];
    await watcher.remind('c1');
    expect(sent()).toEqual([['phone', 'answer', 'Chat c1']]);
    expect(push.payloads[0]!.payload.body).toMatch(/^Reminder: still waiting for your answer\n/);
    expect(push.payloads[0]!.urgency).toBe('high');
    // A page of the phone's in front shows it already: nothing pushed, nothing held for later either.
    watcher.seen('phone', 'p1', true);
    await watcher.remind('c1');
    watcher.seen('phone', 'p1', false);
    await Promise.resolve();
    expect(push.payloads).toHaveLength(1);
    // Answered meanwhile, or the chat is gone: nothing to remind of.
    list = [done('c1', 'm1'), done('c2', 'x')];
    await watcher.remind('c1');
    await watcher.remind('gone');
    expect(push.payloads).toHaveLength(1);
  });

  it('keeps a need for an offline browser as long as a turn may wait for an approval, a day at least', () => {
    expect(pushTtlS(true, 45 * 60_000)).toBe(24 * 60 * 60);
    expect(pushTtlS(true, 3 * 24 * 60 * 60_000 + 1)).toBe(3 * 24 * 60 * 60 + 1);
    expect(pushTtlS(true, 7 * 24 * 60 * 60_000)).toBe(7 * 24 * 60 * 60);
    expect(pushTtlS(false, 7 * 24 * 60 * 60_000)).toBe(6 * 60 * 60);
  });

  it("keeps a need pushed as long as the server's turn timeout when that is longer than a day", async () => {
    const config = CONFIG as { turnTimeoutMs: number };
    const saved = config.turnTimeoutMs;
    config.turnTimeoutMs = 3 * 24 * 60 * 60_000;
    try {
      push.subscribe('phone', { endpoint: PHONE, keys: key(1) }, { done: true, needs: true, sound: false }, 'en');
      list = [done('c2', 'x')];
      await watcher.check();
      list = [summary('c2', { confirmTeam: true, lastReplyId: 'x' })];
      await watcher.check();
      expect(push.payloads.map((p) => [p.payload.kind, p.ttl])).toEqual([['confirm', 3 * 24 * 60 * 60]]);
    } finally {
      config.turnTimeoutMs = saved;
    }
  });

  it('tells of a run that started and ended between two checks, and of nothing for one that left no reply', async () => {
    push.subscribe(undefined, { endpoint: 'https://web.push.apple.com/nosin', keys: key(3) }, prefs, 'en');
    await watcher.check();
    list = [done('c1', 'm0'), done('c2', 'y')];
    await watcher.check();
    expect(sent()).toEqual([['nosin', 'done', 'Chat c2']]);
    // The lead agent designed a team (no reply of an agent), or the run was stopped before one.
    list = [busy('c1', 'm0'), done('c2', 'y')];
    await watcher.check();
    list = [done('c1', 'm0'), done('c2', 'y')];
    await watcher.check();
    expect(sent()).toHaveLength(1);
  });

  it('tells of a chat made and answered between two checks, also one whose run was still ending at the first, once', async () => {
    push.subscribe(undefined, { endpoint: 'https://web.push.apple.com/nosin', keys: key(3) }, prefs, 'en');
    await watcher.check();
    list = [done('c1', 'm0'), done('c2', 'x'), done('c3', 'q1')];
    await watcher.check();
    expect(sent()).toEqual([['nosin', 'done', 'Chat c3']]);
    // Answered, its team checks still running at the first check that sees it: told once they are over.
    list = [done('c1', 'm0'), done('c2', 'x'), done('c3', 'q1'), busy('c4', 'q2')];
    await watcher.check();
    expect(sent()).toHaveLength(1);
    list = [done('c1', 'm0'), done('c2', 'x'), done('c3', 'q1'), done('c4', 'q2')];
    await watcher.check();
    await watcher.check();
    expect(sent()).toEqual([
      ['nosin', 'done', 'Chat c3'],
      ['nosin', 'done', 'Chat c4'],
    ]);
  });

  it('holds what a browser with a page in front is told by the page, and drops it when that page polls again', async () => {
    push.subscribe('phone', { endpoint: PHONE, keys: key(1) }, prefs, 'en');
    await watcher.check();
    watcher.seen('phone', 'p1', true);
    clock += 1000;
    await c1Replies('m1');
    expect(sent()).toEqual([]);
    clock += 2000;
    watcher.seen('phone', 'p1', true);
    clock += PRESENT_MS;
    await watcher.check();
    expect(sent()).toEqual([]);
  });

  it('does not drop what was held at the first poll of a page that came after it: that page starts from it', async () => {
    push.subscribe('phone', { endpoint: PHONE, keys: key(1) }, prefs, 'en');
    await watcher.check();
    watcher.seen('phone', 'p1', true);
    clock += 1000;
    await c1Replies('m1');
    clock += 1000;
    watcher.seen('phone', 'p2', true);
    // The first page went away without saying so: what it was told of is sent.
    clock += PRESENT_MS - 1500;
    watcher.seen('phone', 'p2', true);
    clock += 1000;
    await watcher.check();
    expect(sent()).toEqual([]);
    watcher.seen('phone', 'p2', false);
    await new Promise((r) => setTimeout(r, 0));
    expect(sent()).toEqual([['phone', 'done', 'Chat c1']]);
  });

  it('keeps holding while another page of the browser is still in front', async () => {
    push.subscribe('phone', { endpoint: PHONE, keys: key(1) }, prefs, 'en');
    await watcher.check();
    watcher.seen('phone', 'p1', true);
    watcher.seen('phone', 'p2', true);
    clock += 1000;
    await c1Replies('m1');
    watcher.seen('phone', 'p2', false);
    await watcher.check();
    expect(sent()).toEqual([]);
    clock += 1000;
    watcher.seen('phone', 'p1', true);
    watcher.seen('phone', 'p1', false);
    await watcher.check();
    expect(sent()).toEqual([]);
  });

  it('sends what it held once the page went to the background, or stopped polling', async () => {
    push.subscribe('phone', { endpoint: PHONE, keys: key(1) }, prefs, 'en');
    await watcher.check();
    watcher.seen('phone', 'p1', true);
    await c1Replies('m1');
    expect(sent()).toEqual([]);
    watcher.seen('phone', 'p1', false);
    await new Promise((r) => setTimeout(r, 0));
    expect(sent()).toEqual([['phone', 'done', 'Chat c1']]);

    watcher.seen('phone', 'p1', true);
    await c1Replies('m2');
    expect(sent()).toHaveLength(1);
    clock += PRESENT_MS;
    await watcher.check();
    expect(sent()).toHaveLength(2);
  });

  it('sends what it held when a poll of the page says it is not in front, also when the message that it went away was lost', async () => {
    push.subscribe('phone', { endpoint: PHONE, keys: key(1) }, prefs, 'en');
    await watcher.check();
    watcher.seen('phone', 'p1', true);
    clock += 1000;
    await c1Replies('m1');
    expect(sent()).toEqual([]);
    // The phone locked (its message lost) and was opened again within seconds: the page's first poll
    // starts it again from that list, without saying it is in front.
    clock += 3000;
    watcher.seen('phone', 'p1', false);
    await new Promise((r) => setTimeout(r, 0));
    expect(sent()).toEqual([['phone', 'done', 'Chat c1']]);
  });

  it('drops a held need the user already answered elsewhere', async () => {
    push.subscribe('phone', { endpoint: PHONE, keys: key(1) }, prefs, 'en');
    await watcher.check();
    watcher.seen('phone', 'p1', true);
    list = [summary('c1', { running: true, waiting: true }), done('c2', 'x')];
    await watcher.check();
    list = [busy('c1'), done('c2', 'x')];
    clock += PRESENT_MS;
    await watcher.check();
    expect(sent()).toEqual([]);
  });

  it('reads the conversations only after an event, or while agents are at work', async () => {
    let working = false;
    const quiet = new AlertWatcher({
      list: () => {
        reads++;
        return list;
      },
      get: conversation,
      push,
      busy: () => working,
      now: () => clock,
    });
    push.subscribe('phone', { endpoint: PHONE, keys: key(1) }, prefs, 'en');
    await quiet.check();
    const first = reads;
    await quiet.check();
    await quiet.check();
    expect(reads).toBe(first);
    quiet.touch();
    await quiet.check();
    expect(reads).toBe(first + 1);
    working = true;
    await quiet.check();
    await quiet.check();
    expect(reads).toBe(first + 3);
  });

  it('tells other browsers while one push service does not answer', async () => {
    push.subscribe('phone', { endpoint: PHONE, keys: key(1) }, prefs, 'en');
    push.subscribe('laptop', { endpoint: 'https://fcm.googleapis.com/laptop', keys: key(2) }, prefs, 'en');
    push.hanging = { endpoint: PHONE, waiting: [] };
    await watcher.check();
    list = [busy('c1', 'm0'), done('c2', 'x')];
    await watcher.check();
    list = [done('c1', 'm1'), done('c2', 'x')];
    const first = watcher.check();
    list = [done('c1', 'm1'), done('c2', 'y')];
    const second = watcher.check();
    await new Promise((r) => setTimeout(r, 0));
    expect(sent()).toEqual([
      ['aptop', 'done', 'Chat c1'],
      ['aptop', 'done', 'Chat c2'],
    ]);
    expect(push.hanging.waiting).toHaveLength(2);
    for (const answer of push.hanging.waiting) answer();
    await Promise.all([first, second]);
    expect(sent()).toHaveLength(4);
  });

  it("writes notifications in the browser's language, with no conversation to read from too", () => {
    expect(alertPayload({ id: 'c9', title: '' }, 'approval', undefined, { lang: 'en', prefs })).toMatchObject({
      title: 'Harness Relay',
      body: 'A member needs your decision',
    });
    // A team handed back at a limit: the line, then Relay's own note (no agent's name).
    const handedBack = {
      agents: [],
      messages: [
        {
          id: 'note',
          author: { kind: 'system' as const },
          createdAt: 0,
          parts: [
            { type: 'text' as const, text: '已達接力上限（8 棒），交還給你。可按「讓團隊繼續」接著做。', handBack: 'relay' as const },
          ],
          status: 'done' as const,
        },
      ],
    } as unknown as Conversation;
    expect(alertPayload({ id: 'c9', title: 'Launch' }, 'handback', handedBack, { lang: 'zh-TW', prefs })).toMatchObject({
      title: 'Launch',
      body: '團隊到了上限，交還給你\n已達接力上限（8 棒），交還給你。可按「讓團隊繼續」接著做。',
      kind: 'handback',
    });
    expect(alertPayload({ id: 'c9', title: 'Launch' }, 'handback', undefined, { lang: 'en', prefs }).body).toBe(
      'The team reached a limit and handed the chat back to you',
    );
    expect(testPayload({ lang: 'zh-TW', prefs: { ...prefs, sound: false } })).toMatchObject({
      kind: 'test',
      silent: true,
      url: '/#/settings/notifications',
    });
  });

  it('pushes suggested project adjustments to subscribers wanting needs, holds them in front, and drops stale ones on flush', async () => {
    const active = new Set<string>(['g1:v1', 'g2:v1']);
    const projectWatcher = new AlertWatcher({
      list: () => list,
      get: conversation,
      push,
      now: () => clock,
      hasAdjustments: (groupId, version) => active.has(`${groupId}:${version}`),
    });
    const proposal = (groupId: string, name: string, version: string) => ({
      groupId,
      name,
      version,
      items: [{ id: 'a1', kind: 'reopen' as const, cardId: 'card-1', title: 'Collect the notes', reason: 'Changed' }],
    });

    push.subscribe('phone', { endpoint: PHONE, keys: key(1) }, { done: false, needs: true, sound: true }, 'zh-TW');
    push.subscribe(
      'laptop',
      { endpoint: 'https://fcm.googleapis.com/laptop', keys: key(2) },
      { done: true, needs: false, sound: true },
      'en',
    );
    await projectWatcher.announceProjectAdjustments(proposal('g1', '週報專案', 'v1'));
    expect(push.payloads).toEqual([
      {
        endpoint: PHONE,
        urgency: 'high',
        ttl: pushTtlS(true),
        payload: {
          title: '週報專案',
          body: '首席成員建議調整任務\nCollect the notes',
          tag: 'relay-project-adjustments-g1',
          url: '/#/task/g1/adjustments',
          silent: false,
          kind: 'adjustments',
        },
      },
    ]);
    expect(projectAdjustmentPayload(proposal('g1', '', 'v1'), { lang: 'en', prefs: { ...prefs, sound: false } })).toEqual({
      title: 'Harness Relay',
      body: 'The lead member suggested task adjustments\nCollect the notes',
      tag: 'relay-project-adjustments-g1',
      url: '/#/task/g1/adjustments',
      silent: true,
      kind: 'adjustments',
    });

    // Held while in front; flushed when backgrounded only if the proposal is still waiting.
    push.payloads.length = 0;
    projectWatcher.seen('phone', 'tab1', true);
    await projectWatcher.announceProjectAdjustments(proposal('g1', '週報專案', 'v1'));
    await projectWatcher.announceProjectAdjustments(proposal('g2', '第二專案', 'v1'));
    expect(push.payloads).toEqual([]);
    // g1 was applied/dismissed before the page went away; g2 is still waiting.
    active.delete('g1:v1');
    projectWatcher.seen('phone', 'tab1', false);
    await new Promise((r) => setTimeout(r, 0));
    expect(push.payloads.map((p) => p.payload.url)).toEqual(['/#/task/g2/adjustments']);
  });

  it('pushes background project brief completion and failure with deep-link URLs and drops stale held pushes', async () => {
    const live = new Set(['c1:v1:brief', 'c2:v1:brief', 'c3:v1:briefError']);
    const briefWatcher = new AlertWatcher({
      list: () => list,
      get: conversation,
      push,
      now: () => clock,
      hasBriefSynthesis: (convId, version, kind) => live.has(`${convId}:${version}:${kind}`),
    });
    push.subscribe('phone', { endpoint: PHONE, keys: key(1) }, { done: true, needs: true, sound: true }, 'zh-TW');

    await briefWatcher.announceProjectBrief({
      groupId: 'g1',
      groupName: 'X-threads-LinkedIn-posts-reply-drafts',
      conversationId: 'c1',
      version: 'v1',
      kind: 'brief',
      detail: '確認平台規範與語氣',
    });
    expect(push.payloads).toEqual([
      {
        endpoint: PHONE,
        urgency: 'high',
        ttl: pushTtlS(true),
        payload: {
          title: 'X-threads-LinkedIn-posts-reply-drafts',
          body: '目標與規格已整理完成，等你檢視並儲存\n確認平台規範與語氣',
          tag: 'relay-brief-c1',
          url: '/#/c/c1/brief',
          silent: false,
          kind: 'brief',
        },
      },
    ]);

    expect(
      projectBriefPayload(
        {
          groupId: 'g1',
          groupName: 'Launch',
          conversationId: 'c3',
          version: 'v1',
          kind: 'briefError',
          detail: 'Rate limited',
        },
        { lang: 'en', prefs: { ...prefs, sound: false } },
      ),
    ).toEqual({
      title: 'Launch',
      body: 'Couldn’t summarize the goal & brief\nRate limited',
      tag: 'relay-brief-c3',
      url: '/#/c/c3/brief',
      silent: true,
      kind: 'briefError',
    });

    // Held while foreground; flushed when backgrounded only if version & state are still current.
    push.payloads.length = 0;
    briefWatcher.seen('phone', 'tab1', true);
    await briefWatcher.announceProjectBrief({
      groupId: 'g1',
      groupName: 'Already saved',
      conversationId: 'c1',
      version: 'v1',
      kind: 'brief',
      detail: 'Draft 1',
    });
    await briefWatcher.announceProjectBrief({
      groupId: 'g2',
      groupName: 'Still waiting',
      conversationId: 'c2',
      version: 'v1',
      kind: 'brief',
      detail: 'Draft 2',
    });
    expect(push.payloads).toEqual([]);
    live.delete('c1:v1:brief');
    briefWatcher.seen('phone', 'tab1', false);
    await new Promise((r) => setTimeout(r, 0));
    expect(push.payloads.map((p) => p.payload.url)).toEqual(['/#/c/c2/brief']);

    // briefError uses normal urgency, obeys prefs.done (not prefs.needs), defers during quiet hours,
    // and drops stale deferred errors if the synthesis was already cleared/retried before quiet hours end.
    push.payloads.length = 0;
    // Set clock to 23:00 UTC (inside quiet 22:00–07:00 UTC).
    clock = Date.UTC(2026, 5, 1, 23, 0, 0);
    live.add('c4:v1:briefError');
    live.add('c5:v1:briefError');
    push.subscribe(
      'laptop',
      { endpoint: 'https://fcm.googleapis.com/laptop', keys: key(2) },
      { done: true, needs: false, sound: true, quietHours: { enabled: true, startHour: 22, endHour: 7, timeZone: 'UTC' } },
      'en',
    );
    // Replace phone prefs so it wants needs=true, done=false (must NOT receive briefError, MUST receive brief even during quiet hours).
    push.subscribe(
      'phone',
      { endpoint: PHONE, keys: key(1) },
      { done: false, needs: true, sound: true, quietHours: { enabled: true, startHour: 22, endHour: 7, timeZone: 'UTC' } },
      'en',
    );

    // Urgent brief breaks through quiet hours to phone (needs=true) and skips laptop (needs=false).
    await briefWatcher.announceProjectBrief({
      groupId: 'g2',
      groupName: 'Urgent Brief',
      conversationId: 'c2',
      version: 'v1',
      kind: 'brief',
      detail: 'Ready now',
    });
    expect(push.payloads.map((p) => [p.endpoint, p.payload.kind, p.urgency])).toEqual([[PHONE, 'brief', 'high']]);

    // briefError skips phone (done=false) and defers for laptop (quiet hours).
    push.payloads.length = 0;
    await briefWatcher.announceProjectBrief({
      groupId: 'g4',
      groupName: 'Stale Fail',
      conversationId: 'c4',
      version: 'v1',
      kind: 'briefError',
      detail: 'Old error',
    });
    await briefWatcher.announceProjectBrief({
      groupId: 'g5',
      groupName: 'Live Fail',
      conversationId: 'c5',
      version: 'v1',
      kind: 'briefError',
      detail: 'Still failing',
    });
    expect(push.payloads).toEqual([]);

    // c4's failed draft is retried/discarded before quiet hours end; c5 remains failed.
    live.delete('c4:v1:briefError');
    clock = Date.UTC(2026, 5, 2, 7, 5, 0);
    await briefWatcher.check();
    expect(push.payloads).toEqual([
      {
        endpoint: 'https://fcm.googleapis.com/laptop',
        urgency: 'normal',
        ttl: pushTtlS(false),
        payload: {
          title: 'Live Fail',
          body: 'Couldn’t summarize the goal & brief\nStill failing',
          tag: 'relay-brief-c5',
          url: '/#/c/c5/brief',
          silent: false,
          kind: 'briefError',
        },
      },
    ]);
  });

  it('pushes background global Ask-the-Lead notifications, respects prefs/hold/quiet-hours, and drops already-read ones', async () => {
    const unread = new Set(['n1', 'n2', 'n3', 'n4', 'n5', 'n6']);
    push.subscribe('phone', { endpoint: PHONE, keys: key(1) }, { done: true, needs: false, sound: true }, 'en');
    push.subscribe(
      'laptop',
      { endpoint: 'https://fcm.googleapis.com/laptop', keys: key(2) },
      { done: false, needs: true, sound: true },
      'en',
    );
    const wsWatcher = new AlertWatcher({
      list: () => [],
      get: () => undefined,
      push,
      now: () => clock,
      hasUnreadWorkspaceAsk: (id) => unread.has(id),
    });

    // Subscribers with done=false (laptop) are skipped; done=true (phone) receives both completion and error.
    await wsWatcher.announceWorkspaceAsk({
      notificationId: 'n1',
      messageId: 'm1',
      kind: 'workspaceAsk',
      agent: 'Claude Code',
      detail: 'All projects are healthy.',
    });
    await wsWatcher.announceWorkspaceAsk({
      notificationId: 'n2',
      messageId: 'm2',
      kind: 'workspaceAskError',
      agent: 'Claude Code',
      detail: 'Lead member timed out.',
    });

    expect(push.payloads).toEqual([
      {
        endpoint: PHONE,
        urgency: 'normal',
        ttl: pushTtlS(false),
        payload: {
          title: 'Ask the lead member',
          body: 'Claude Code answered your quick question\nAll projects are healthy.',
          tag: 'relay-workspace-ask',
          url: '/#/ask-lead',
          silent: false,
          kind: 'workspaceAsk',
        },
      },
      {
        endpoint: PHONE,
        urgency: 'normal',
        ttl: pushTtlS(false),
        payload: {
          title: 'Ask the lead member',
          body: 'Claude Code couldn’t finish answering your quick question\nLead member timed out.',
          tag: 'relay-workspace-ask',
          url: '/#/ask-lead',
          silent: false,
          kind: 'workspaceAskError',
        },
      },
    ]);

    // Held while foreground: flushed on background only if still unread; dropped if read/cleared before flush.
    push.payloads.length = 0;
    wsWatcher.seen('phone', 'tab1', true);
    await wsWatcher.announceWorkspaceAsk({
      notificationId: 'n3',
      messageId: 'm3',
      kind: 'workspaceAsk',
      agent: 'Claude Code',
      detail: 'Already read in panel',
    });
    await wsWatcher.announceWorkspaceAsk({
      notificationId: 'n4',
      messageId: 'm4',
      kind: 'workspaceAsk',
      agent: 'Claude Code',
      detail: 'Still unread when backgrounded',
    });
    expect(push.payloads).toEqual([]);
    unread.delete('n3');
    wsWatcher.seen('phone', 'tab1', false);
    await new Promise((r) => setTimeout(r, 0));
    expect(push.payloads.map((p) => p.payload.body)).toEqual(['Claude Code answered your quick question\nStill unread when backgrounded']);

    // Deferred during quiet hours: dropped if read before quiet hours end, delivered otherwise.
    push.payloads.length = 0;
    clock = Date.UTC(2026, 5, 1, 23, 0, 0);
    push.subscribe(
      'phone',
      { endpoint: PHONE, keys: key(1) },
      { done: true, needs: false, sound: true, quietHours: { enabled: true, startHour: 22, endHour: 7, timeZone: 'UTC' } },
      'en',
    );
    await wsWatcher.announceWorkspaceAsk({
      notificationId: 'n5',
      messageId: 'm5',
      kind: 'workspaceAsk',
      agent: 'Claude Code',
      detail: 'Read before morning',
    });
    await wsWatcher.announceWorkspaceAsk({
      notificationId: 'n6',
      messageId: 'm6',
      kind: 'workspaceAskError',
      agent: 'Claude Code',
      detail: 'Still unread in morning',
    });
    expect(push.payloads).toEqual([]);
    unread.delete('n5');
    clock = Date.UTC(2026, 5, 2, 7, 5, 0);
    await wsWatcher.check();
    expect(push.payloads).toEqual([
      {
        endpoint: PHONE,
        urgency: 'normal',
        ttl: pushTtlS(false),
        payload: {
          title: 'Ask the lead member',
          body: 'Claude Code couldn’t finish answering your quick question\nStill unread in morning',
          tag: 'relay-workspace-ask',
          url: '/#/ask-lead',
          silent: false,
          kind: 'workspaceAskError',
        },
      },
    ]);
  });
});
