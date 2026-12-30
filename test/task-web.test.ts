/*
 * Task groups in the page (src/web/taskGroups.ts, src/web/route.ts): which moves warn and what about,
 * the board's columns and threads, the board's own route, and which chat works in its project's folder.
 */
import { describe, expect, it } from 'vitest';
import { t as serverT, withLang } from '../src/server/i18n';
import { autoTeam } from '../src/web/autoTeam';
import {
  ADJUSTMENT_LEAD_SENDER,
  HAND_BACK_REASONS,
  TASK_REVIEWS,
  type ConversationGroup,
  type ConversationSummary,
  type TaskAutomation,
  type TaskCard,
  type TaskMessage,
} from '../src/shared/types';
import { emptyProjectDraft } from '../src/web/components/NewProject';
import { en } from '../src/web/locales/en';
import { zhTW } from '../src/web/locales/zh-TW';
import { hashFor, routeFromHash } from '../src/web/route';
import { statusLabel } from '../src/web/util';
import {
  PROJECT_GOAL_FOLD_LINES,
  adjustmentJumpAlign,
  adjustmentJumpFollowsResize,
  awaitsReview,
  forgetsMadeGroup,
  heldBy,
  pendingMessagesExpanded,
  projectGoalExceedsLines,
  projectGoalFolds,
  projectGoalShowsToggle,
  projectGroupStep,
  boardCardsHeight,
  boardColumns,
  boardProgress,
  cardsByThread,
  chatProjectFolder,
  columnCardsHeight,
  decisionThreads,
  normalizeProjectStart,
  offersChatReadNow,
  previewCardCount,
  projectStartOptions,
  offersReadNow,
  taskAutomationState,
  taskDecision,
  taskFinished,
  taskGroupName,
  taskMove,
  taskThreads,
  type CardSort,
} from '../src/web/taskGroups';
import {
  LEAD_RECIPIENT,
  messageDays,
  messageParties,
  messageRows,
  NO_THREAD,
  searchMessages,
  USER_RECIPIENT,
} from '../src/web/projectMessages';
import { snippetAround } from '../src/shared/search';
import { segments, shownSegments } from '../src/web/chat';

const conv = (id: string, over: Partial<ConversationSummary> = {}): ConversationSummary => ({
  id,
  title: id.toUpperCase(),
  createdAt: Number(id.replace(/\D/g, '')) || 1,
  updatedAt: 1,
  agents: [],
  running: false,
  ...over,
});

const groups: ConversationGroup[] = [
  { id: 'task', name: 'Launch', task: { goal: 'Ship', since: 1 } },
  { id: 'other-task', name: 'Docs', task: { goal: '', since: 1 } },
  { id: 'plain', name: 'Plain' },
];

describe('moves that warn', () => {
  const list = [
    conv('c1', { groupId: 'task' }),
    conv('c2', { groupId: 'task', branchFrom: { id: 'c1', title: 'C1' }, running: true }),
    conv('c3'),
    conv('c4', { groupId: 'plain' }),
  ];

  it('warns of nothing for a move between plain groups', () => {
    expect(taskMove(list, groups, 'c3', null, 'plain')).toBeUndefined();
    expect(taskMove(list, groups, 'c4', 'plain', null)).toBeUndefined();
    expect(taskMove(list, groups, 'c1', 'task', 'task')).toBeUndefined();
  });

  it('says which task group a move joins or leaves, with the branches that go along and whether they are at work', () => {
    expect(taskMove(list, groups, 'c3', null, 'task')).toEqual({
      convId: 'c3',
      title: 'C3',
      family: 1,
      to: 'task',
      joins: groups[0],
      running: false,
    });
    expect(taskMove(list, groups, 'c1', 'task', null)).toEqual({
      convId: 'c1',
      title: 'C1',
      family: 2,
      to: null,
      leaves: groups[0],
      running: true,
    });
    const across = taskMove(list, groups, 'c1', 'task', 'other-task')!;
    expect(across.leaves?.id).toBe('task');
    expect(across.joins?.id).toBe('other-task');
  });

  it('names the task group a chat is a thread of, for the branch dialog', () => {
    expect(taskGroupName(list, groups, 'c1')).toBe('Launch');
    expect(taskGroupName(list, groups, 'c4')).toBeUndefined();
    expect(taskGroupName(list, groups, 'c3')).toBeUndefined();
  });

  it('keeps a [PASS] reply’s task card on screen', () => {
    const segs = segments([
      { type: 'text', text: '[PASS]' },
      { type: 'task', groupId: 'task', name: 'Launch', actions: [{ kind: 'message', text: 'hi', status: 'sent' }] },
    ]);
    expect(shownSegments(segs, true, false).shown.map((s) => s.kind)).toEqual(['task']);
  });

  it('lists a task’s threads, the oldest first', () => {
    expect(taskThreads(list, 'task').map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(taskThreads(list, 'plain').map((c) => c.id)).toEqual(['c4']);
  });

  it('lists the threads waiting for the user’s decision in For me to handle, in the threads’ order', () => {
    const threads = [
      conv('c1', { running: true }),
      conv('c2', { waiting: true, running: true }),
      conv('c3', { lastStatus: 'done', updatedAt: 9 }),
      conv('c4', { confirmTeam: true }),
      conv('c5', { asking: true }),
      // A question or a held-up goal while the team is still at work is not the user's to decide yet.
      conv('c6', { asking: true, running: true }),
      conv('c7', { blocked: true }),
      conv('c8', { blocked: true, running: true }),
      // A team Relay stopped at one of its limits and handed back: the user's, once it no longer runs.
      conv('c9', { handedBack: true, lastStatus: 'done' }),
      conv('c10', { handedBack: true, running: true }),
    ];
    expect(decisionThreads(threads).map(({ conv, status }) => [conv.id, status])).toEqual([
      ['c2', 'waiting'],
      ['c4', 'confirm'],
      ['c5', 'answer'],
      ['c7', 'blocked'],
      ['c9', 'handback'],
    ]);
    expect(decisionThreads([])).toEqual([]);
    expect([taskDecision('running'), taskDecision('unread'), taskDecision('error'), taskDecision(undefined)]).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('offers to read waiting project messages now only from an idle task with no decision of the user’s but a hand-back', () => {
    const idle = { running: false };
    expect(offersReadNow(idle, 2, undefined)).toBe(true);
    // Reading them is the user going on from where Relay handed the team back, as Let the team continue would.
    expect(offersReadNow(idle, 2, 'handback')).toBe(true);
    for (const decision of ['waiting', 'confirm', 'answer', 'blocked'] as const) expect(offersReadNow(idle, 2, decision)).toBe(false);
    expect(offersReadNow(idle, 0, undefined)).toBe(false);
    expect(offersReadNow({ running: true }, 2, undefined)).toBe(false);
    expect(offersReadNow({ running: false, hasQueuedMessages: true }, 2, 'handback')).toBe(false);
  });

  it('calls a task finished only when it has cards, all of them done, and nothing goes on or waits for the user', () => {
    const idle = { running: false };
    const done = [{ status: 'done' as const }, { status: 'done' as const }];
    expect(taskFinished(idle, done, undefined)).toBe(true);
    // No cards: nothing says its work is over.
    expect(taskFinished(idle, [], undefined)).toBe(false);
    for (const status of ['todo', 'doing', 'blocked'] as const) expect(taskFinished(idle, [...done, { status }], undefined)).toBe(false);
    // At work, or with a message of the user's queued: the messages are taken at its next turn, which is coming.
    expect(taskFinished({ running: true }, done, undefined)).toBe(false);
    expect(taskFinished({ running: false, hasQueuedMessages: true }, done, undefined)).toBe(false);
    // Its last turn failed, seen or not: its work may not be over, so the messages are not said to wait for a next turn.
    expect(taskFinished({ running: false, lastStatus: 'error' }, done, undefined)).toBe(false);
    expect(taskFinished({ running: false, lastStatus: 'done' }, done, undefined)).toBe(true);
    // Waiting for the user (a hand-back included): For me to handle says what to do, not that it is done.
    for (const decision of ['waiting', 'confirm', 'answer', 'blocked', 'handback'] as const)
      expect(taskFinished(idle, done, decision)).toBe(false);
  });

  it('says the messages waiting for a finished task are kept for its next turn, quietly, in both languages', () => {
    expect(en.taskGroup.waitingLater(1)).toBe('Done · 1 new message kept for its next turn');
    expect(en.taskGroup.waitingLater(5)).toBe('Done · 5 new messages kept for its next turn');
    expect(zhTW.taskGroup.waitingLater(5)).toBe('已完成 · 5 則新訊息留到它下一回合');
    // Not the words of a task still behind on them.
    expect(en.taskGroup.waitingLater(5)).not.toBe(en.taskGroup.waiting(5));
    expect(zhTW.taskGroup.waitingLater(5)).not.toContain('等它讀');
  });

  it('offers to process pending project messages directly in a chat only on an idle, connected task-wakes, task-permission, or task-reply-cycle hand-back', () => {
    const ready: Parameters<typeof offersChatReadNow>[0] = {
      inProject: true,
      connected: true,
      hasTeam: true,
      running: false,
      commandRunning: false,
      held: false,
      queued: false,
      paused: false,
      awaitingConfirm: false,
      waitingApproval: false,
      blocked: false,
      reason: 'task-wakes',
    };
    expect(offersChatReadNow(ready)).toBe(true);
    expect(offersChatReadNow({ ...ready, reason: 'task-permission' })).toBe(true);
    expect(offersChatReadNow({ ...ready, reason: 'task-reply-cycle' })).toBe(true);
    for (const reason of [undefined, 'relay', 'job-wakes', 'checks', 'task-review'] as const) {
      expect(offersChatReadNow({ ...ready, reason })).toBe(false);
    }
    expect(offersChatReadNow({ ...ready, inProject: false })).toBe(false);
    expect(offersChatReadNow({ ...ready, connected: false })).toBe(false);
    expect(offersChatReadNow({ ...ready, hasTeam: false })).toBe(false);
    expect(offersChatReadNow({ ...ready, running: true })).toBe(false);
    expect(offersChatReadNow({ ...ready, commandRunning: true })).toBe(false);
    expect(offersChatReadNow({ ...ready, held: true })).toBe(false);
    expect(offersChatReadNow({ ...ready, queued: true })).toBe(false);
    expect(offersChatReadNow({ ...ready, paused: true })).toBe(false);
    expect(offersChatReadNow({ ...ready, awaitingConfirm: true })).toBe(false);
    expect(offersChatReadNow({ ...ready, waitingApproval: true })).toBe(false);
    expect(offersChatReadNow({ ...ready, blocked: true })).toBe(false);
  });

  it('explains every hand-back reason in both locales', () => {
    for (const reason of HAND_BACK_REASONS) {
      // A task done and waiting for the user's review was not stopped at a limit: it says so instead.
      if (reason === 'task-review') {
        expect(en.taskGroup.handBackReason[reason]).toContain('waiting for your review');
        expect(zhTW.taskGroup.handBackReason[reason]).toContain('等你審核');
        continue;
      }
      expect(en.taskGroup.handBackReason[reason]).toContain('Back to you');
      expect(zhTW.taskGroup.handBackReason[reason]).toContain('交還給你');
    }
  });
});

describe('the board', () => {
  const card = (id: string, status: TaskCard['status']): TaskCard => ({
    id,
    title: id,
    status,
    author: { kind: 'user' },
    createdAt: 1,
    updatedAt: 1,
  });

  it('puts each card in its column, the columns in order', () => {
    const columns = boardColumns([card('a', 'done'), card('b', 'todo'), card('c', 'done'), card('d', 'blocked')]);
    expect(columns.map((c) => [c.status, c.cards.map((x) => x.id)])).toEqual([
      ['todo', ['b']],
      ['doing', []],
      ['blocked', ['d']],
      ['done', ['a', 'c']],
    ]);
    expect(boardProgress([card('a', 'done'), card('b', 'todo')])).toEqual({ counts: { todo: 1, doing: 0, blocked: 0, done: 1 }, total: 2 });
  });

  it('groups assigned cards by task, surfaces blocked and in-progress first, and never collapses a single extra card into +1', () => {
    const cards: TaskCard[] = [
      { ...card('d1', 'done'), threadId: 't1' },
      { ...card('u1', 'todo') },
      { ...card('t1', 'todo'), threadId: 't1' },
      { ...card('i1', 'doing'), threadId: 't1' },
      { ...card('b1', 'blocked'), threadId: 't1' },
      { ...card('i2', 'doing'), threadId: 't1' },
      { ...card('t2', 'todo'), threadId: 't2' },
    ];
    const grouped = cardsByThread(cards);
    expect([...grouped.keys()]).toEqual(['t1', 't2']);
    expect(grouped.get('t1')?.map((c) => c.id)).toEqual(['b1', 'i1', 'i2', 't1', 'd1']);
    expect(grouped.get('t2')?.map((c) => c.id)).toEqual(['t2']);
    expect([...cardsByThread([]).keys()]).toEqual([]);
    expect(previewCardCount(0, 3)).toBe(0);
    expect(previewCardCount(2, 1)).toBe(1);
    expect(previewCardCount(3, 3)).toBe(3);
    expect(previewCardCount(4, 3)).toBe(2);
    expect(previewCardCount(5, 5)).toBe(5);
    expect(previewCardCount(6, 5)).toBe(4);
  });

  it('finds literal text in titles, notes, assigned chats and agents, across columns', () => {
    const thread = conv('c1', { title: '介面規格', agents: [{ name: 'Shan', provider: 'claude' }] });
    const cards: TaskCard[] = [
      { ...card('a', 'todo'), title: 'Check [V2]', threadId: 'c1' },
      { ...card('b', 'done'), notes: 'Review: [v2]', author: { kind: 'agent', threadId: 'c7', name: 'Mila' } },
    ];
    const visible = (query: string) =>
      boardColumns(cards, {
        query,
        sort: 'board',
        lang: 'zh-TW',
        threads: [thread],
        titleOf: (id) => (id === thread.id ? thread.title : undefined),
      }).flatMap((column) => column.cards.map((c) => c.id));
    expect(visible('[v2]')).toEqual(['a', 'b']);
    expect(visible('[v.]')).toEqual([]);
    expect(visible('面規')).toEqual(['a']);
    expect(visible('@SHAN')).toEqual(['a']);
    expect(visible('mila')).toEqual(['b']);
    expect(visible('  ')).toEqual(['a', 'b']);
  });

  it('orders only within columns, retaining the original order for ties and the unfiltered column totals', () => {
    const cards = [
      { ...card('a', 'doing'), title: 'Step 10', createdAt: 1, updatedAt: 5 },
      { ...card('b', 'done'), title: 'Done' },
      { ...card('c', 'doing'), title: 'Step 2', createdAt: 3, updatedAt: 4 },
      { ...card('d', 'doing'), title: 'step 2', createdAt: 3, updatedAt: 6 },
    ];
    const columns = (sort: CardSort, query = '') => boardColumns(cards, { query, sort, lang: 'en', threads: [], titleOf: () => undefined });
    const doing = (sort: CardSort) =>
      columns(sort)
        .find((col) => col.status === 'doing')!
        .cards.map((c) => c.id);
    expect(doing('title')).toEqual(['c', 'd', 'a']);
    expect(doing('created')).toEqual(['c', 'd', 'a']);
    expect(doing('updated')).toEqual(['d', 'a', 'c']);
    expect(doing('board')).toEqual(['a', 'c', 'd']);
    expect(columns('created', 'Step 2').map((c) => [c.cards.length, c.total])).toEqual([
      [0, 0],
      [2, 3],
      [0, 0],
      [0, 1],
    ]);
    expect(cards.map((c) => c.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('has a route of its own, which round-trips', () => {
    expect(routeFromHash('#/task/abc-123')).toEqual({ page: 'task', id: 'abc-123' });
    expect(hashFor({ page: 'task', id: 'a b' })).toBe('#/task/a%20b');
    expect(routeFromHash(hashFor({ page: 'task', id: 'a b' }))).toEqual({ page: 'task', id: 'a b' });
    expect(routeFromHash('#/task/')).toEqual({ page: 'home' });
    expect(routeFromHash('#/task/%E0%A4%A')).toEqual({ page: 'home' });
  });

  it('starts New chat in a project from its own route, which round-trips', () => {
    expect(routeFromHash('#/new/abc-123')).toEqual({ page: 'new', group: 'abc-123' });
    expect(hashFor({ page: 'new', group: 'a b' })).toBe('#/new/a%20b');
    expect(routeFromHash(hashFor({ page: 'new', group: 'a b' }))).toEqual({ page: 'new', group: 'a b' });
    expect(hashFor({ page: 'new' })).toBe('#/new');
    expect(routeFromHash('#/new/')).toEqual({ page: 'home' });
    expect(routeFromHash('#/new/%E0%A4%A')).toEqual({ page: 'new' });
  });
});

describe('a project’s task review', () => {
  const reviewing = (id: string, over: Partial<ConversationSummary> = {}) =>
    conv(id, { handedBack: true, handBackReason: 'task-review', ...over });

  it('says a task handed back for review waits for the user’s review, not that it was handed back at a limit', () => {
    expect(awaitsReview(reviewing('c1'))).toBe(true);
    expect(awaitsReview(reviewing('c1', { running: true }))).toBe(false);
    expect(awaitsReview(conv('c1', { handedBack: true, handBackReason: 'relay' }))).toBe(false);
    for (const [m, words] of [
      [en.sidebar, 'Waiting for your review'],
      [zhTW.sidebar, '等你審核'],
    ] as const) {
      expect(statusLabel('handback', reviewing('c1'), m)).toBe(words);
      expect(statusLabel('handback', conv('c1', { handBackReason: 'relay' }), m)).toBe(m.status.handback);
      expect(statusLabel('running', reviewing('c1'), m)).toBe(m.status.running);
    }
  });

  it('says what a waiting task waits for: failed start, user review, stalled upstream, unfinished deps, or ready', () => {
    const tasks = [conv('c1', { title: 'Rules' }), reviewing('c2', { title: 'Data' }), conv('c3', { title: 'Copy' })];
    expect(heldBy(undefined, tasks)).toBeUndefined();
    expect(heldBy({ dependsOn: ['c1'] }, tasks)).toBeUndefined();
    expect(heldBy({ held: true, dependsOn: ['c1', 'c2', 'gone'] }, tasks)).toEqual({
      kind: 'review',
      review: true,
      titles: ['Data'],
    });
    expect(heldBy({ held: true, dependsOn: ['c1', 'c3'] }, tasks)).toEqual({
      kind: 'waiting',
      review: false,
      titles: ['Rules', 'Copy'],
    });
    expect(heldBy({ held: true, dependsOn: ['c1'], waitsFor: [], openingError: 'CLI offline' }, tasks)).toEqual({
      kind: 'failed',
      review: false,
      titles: [],
      error: 'CLI offline',
    });
    expect(heldBy({ held: true, dependsOn: ['c1'], waitsFor: ['c1'] }, tasks, [{ id: 'c1', stalled: 'error' }])).toEqual({
      kind: 'stalled',
      review: false,
      titles: ['Rules'],
    });
    expect(
      heldBy({ held: true, dependsOn: ['c4'], waitsFor: ['c4'] }, [
        ...tasks,
        conv('c4', { title: 'Schema', handedBack: true, handBackReason: 'task-unshared' }),
      ]),
    ).toEqual({
      kind: 'unshared',
      review: false,
      titles: ['Schema'],
    });
    expect(en.taskGroup.heldUnshared(['Schema'])).toBe('Starts once “Schema” shares its changes');
    expect(zhTW.taskGroup.heldUnshared(['Schema'])).toBe('等「Schema」分享變更後開始');
    // All upstream tasks finished with no opening error: never produces an empty title sentence.
    expect(heldBy({ held: true, dependsOn: ['c1'], waitsFor: [] }, tasks)).toEqual({
      kind: 'ready',
      review: false,
      titles: [],
    });
    // A failed New project try: what it does with the group made before, and when it forgets it.
    expect(projectGroupStep(undefined, 'Launch')).toBe('create');
    expect(projectGroupStep({ id: 'g', name: 'Launch' }, 'Launch')).toBe('keep');
    expect(projectGroupStep({ id: 'g', name: 'Launch' }, 'Launch v2')).toBe('rename');
    expect(forgetsMadeGroup({ status: 404 })).toBe(true);
    expect(forgetsMadeGroup({ status: 404, code: 'cwd-missing' })).toBe(false);
    expect(forgetsMadeGroup({ status: 400 })).toBe(false);
    expect(forgetsMadeGroup(new Error('offline'))).toBe(false);
    // Those finished already are not named, when the server says which are not (`waitsFor`).
    expect(heldBy({ held: true, dependsOn: ['c1', 'c3'], waitsFor: ['c3'] }, tasks)).toEqual({
      kind: 'waiting',
      review: false,
      titles: ['Copy'],
    });
    expect(en.taskGroup.held(['Rules'])).toBe('Starts once “Rules” is done');
    expect(en.taskGroup.held(['Rules', 'Copy', 'Data'])).toBe('Starts once “Rules”, “Copy” and “Data” are done');
    expect(en.taskGroup.heldReview(['Data'])).toBe('Starts once you approve “Data”');
    expect(zhTW.taskGroup.held(['Rules', 'Copy'])).toBe('等「Rules」、「Copy」完成後開始');
    expect(zhTW.taskGroup.heldReview(['Data'])).toBe('等你審核「Data」後開始');
  });
});

describe("the board's column heights", () => {
  /** Cards of these heights, 8 apart, from the list's top. */
  const cards = (...heights: number[]) => {
    let top = 0;
    return heights.map((height) => {
      const card = { top, height };
      top += height + 8;
      return card;
    });
  };

  it('shows a column down to the middle of the card shown in half, and all of a column with no more', () => {
    expect(columnCardsHeight(cards(100, 200, 80, 90), 2.5)).toBe(100 + 8 + 200 + 8 + 40);
    expect(columnCardsHeight(cards(100, 200, 81), 2.5)).toBe(357); // rounded up, never cut short
    expect(columnCardsHeight(cards(100, 200), 2.5)).toBeUndefined();
    expect(columnCardsHeight(cards(100, 60), 1.5)).toBe(100 + 8 + 30);
    expect(columnCardsHeight(cards(100), 1.5)).toBeUndefined();
  });

  it('gives every column one height, the lowest of theirs, so the ones that scroll end on one line and none shows more than its share', () => {
    const tall = cards(200, 220, 180);
    const short = cards(120, 120, 120, 120);
    expect(boardCardsHeight([tall, short, cards(90)], 2.5)).toBe(columnCardsHeight(short, 2.5));
    expect(boardCardsHeight([tall, [], cards(90)], 2.5)).toBe(columnCardsHeight(tall, 2.5));
    expect(boardCardsHeight([cards(100, 100), []], 2.5)).toBeUndefined();
  });
});

describe('a chat in its project’s folder', () => {
  const withRoot: ConversationGroup[] = [{ id: 'p', name: 'Game', task: { goal: 'Ship', since: 1, root: '/work/game' } }, ...groups];
  const list = [conv('c1', { groupId: 'p' }), conv('c2', { groupId: 'task' }), conv('c3')];

  it('works there when its project’s folder is its working directory, as the sidebar’s list says', () => {
    expect(chatProjectFolder({ id: 'c1', settings: { cwd: '/work/game' } }, list, withRoot)).toBe('/work/game');
    // Its own folder (a chat from before the project had one), a project without a folder, no project.
    expect(chatProjectFolder({ id: 'c1', settings: { cwd: '/work/other' } }, list, withRoot)).toBeUndefined();
    expect(chatProjectFolder({ id: 'c2', settings: { cwd: '/work/game' } }, list, withRoot)).toBeUndefined();
    expect(chatProjectFolder({ id: 'c3', settings: { cwd: '/work/game' } }, list, withRoot)).toBeUndefined();
    // Until the list and groups have loaded.
    expect(chatProjectFolder({ id: 'c1', settings: { cwd: '/work/game' } }, undefined, withRoot)).toBeUndefined();
    expect(chatProjectFolder(undefined, list, withRoot)).toBeUndefined();
  });
});

describe('searching project messages', () => {
  const received = (day: string) => Date.parse(day);
  const messages: TaskMessage[] = [
    { id: '1', seq: 1, createdAt: received('2026-11-30T15:59:00Z'), text: '交付時間 C++  [v2]' },
    {
      id: '2',
      seq: 2,
      createdAt: received('2026-11-30T16:00:00Z'),
      text: 'Please review',
      from: { threadId: 'design-a', title: '舊名稱', name: 'Claude' },
      to: { threadId: 'docs', title: '文件' },
    },
    {
      id: '3',
      seq: 3,
      createdAt: received('2026-11-30T16:01:00Z'),
      text: 'Please review',
      from: { threadId: 'design-b', title: '設計', name: 'Claude' },
    },
    {
      id: '4',
      seq: 4,
      createdAt: received('2026-11-30T16:02:00Z'),
      text: 'What is the overall status?',
      toLead: true,
      askId: 'ask-1',
    },
  ];
  const rows = messageRows(messages, (id) => (id === 'design-a' ? '設計' : undefined), {
    fromUser: '你',
    toAll: '所有對話',
    toMe: '我',
    toLead: '首席成員',
  });

  it('orders project messages newest first by default, supports oldest first, never mutates input, and breaks equal-timestamp ties by seq', () => {
    expect(messages.map((m) => m.id)).toEqual(['1', '2', '3', '4']);
    expect(rows.map((r) => r.message.id)).toEqual(['4', '3', '2', '1']);
    const oldestRows = messageRows(
      messages,
      (id) => (id === 'design-a' ? '設計' : undefined),
      { fromUser: '你', toAll: '所有對話', toMe: '我', toLead: '首席成員' },
      'oldest',
    );
    expect(oldestRows.map((r) => r.message.id)).toEqual(['1', '2', '3', '4']);
    const tied: TaskMessage[] = [
      { id: 'a', seq: 10, createdAt: 5000, text: 'older seq' },
      { id: 'b', seq: 12, createdAt: 5000, text: 'newer seq' },
      { id: 'c', seq: 9, createdAt: 6000, text: 'newer time' },
      { id: 'd', seq: 11, createdAt: 5000, text: 'middle seq' },
    ];
    const labels = { fromUser: '你', toAll: '所有對話', toMe: '我', toLead: '首席成員' };
    expect(messageRows(tied, () => undefined, labels, 'newest').map((r) => r.message.id)).toEqual(['c', 'b', 'd', 'a']);
    expect(messageRows(tied, () => undefined, labels, 'oldest').map((r) => r.message.id)).toEqual(['a', 'd', 'b', 'c']);
  });

  it('matches literal substrings in bodies, current and former chats, member names and localized participants (newest first)', () => {
    const matching = (query: string) => searchMessages(rows, [query], '', '').map((r) => r.message.id);
    expect(matching('付時')).toEqual(['1']);
    expect(matching('c++  [V2]')).toEqual(['1']);
    expect(matching('設計')).toEqual(['3', '2']);
    expect(matching('文件')).toEqual(['2']);
    expect(matching('@cLaUdE')).toEqual(['3', '2']);
    expect(matching('你')).toEqual(['4', '1']);
    expect(matching('所有對話')).toEqual(['3', '1']);
    expect(matching('首席成員')).toEqual(['4']);
    expect(snippetAround('a'.repeat(200) + messages[0]!.text, ['c++  [v2]'], 20, true)).toContain('C++  [v2]');
    expect(snippetAround('a'.repeat(4000), ['a'], 120, true).length).toBe(121);
    const longPhrase = '交付'.repeat(90);
    expect(snippetAround('a'.repeat(100) + longPhrase + 'b'.repeat(100), [longPhrase], 120, true)).toContain(longPhrase);
  });

  it('intersects filters by identity including the user, lead member, and broadcast, even with duplicate chat titles', () => {
    expect(messageParties(rows, 'from')).toEqual([
      { id: 'design-b', title: '設計 · design-b' },
      { id: 'design-a', title: '設計 · design-a' },
    ]);
    // Keeps the newest historical title for a deleted thread that sent messages under two titles.
    const renamedRows = messageRows(
      [
        { id: 'r1', seq: 1, createdAt: 1000, text: 'old', from: { threadId: 'gone', title: 'Old Title', name: 'Claude' } },
        { id: 'r2', seq: 2, createdAt: 2000, text: 'new', from: { threadId: 'gone', title: 'New Title', name: 'Claude' } },
      ],
      () => undefined,
      { fromUser: '你', toAll: '所有對話', toMe: '我', toLead: '首席成員' },
    );
    expect(messageParties(renamedRows, 'from')).toEqual([{ id: 'gone', title: 'New Title' }]);

    expect(messageParties(rows, 'to')).toEqual([{ id: 'docs', title: '文件' }]);
    const byId = (id: string) => rows.find((r) => r.message.id === id)!;
    expect(searchMessages(rows, ['review'], 'design-a', 'docs')).toEqual([byId('2')]);
    expect(searchMessages(rows, ['review'], 'design-b', 'docs')).toEqual([]);
    expect(searchMessages(rows, [], NO_THREAD, NO_THREAD)).toEqual([byId('1')]);
    expect(searchMessages(rows, [], '', NO_THREAD)).toEqual([byId('3'), byId('1')]);
    expect(searchMessages(rows, [], NO_THREAD, LEAD_RECIPIENT)).toEqual([byId('4')]);
    expect(searchMessages(rows, [], '', USER_RECIPIENT)).toEqual([]);
  });

  it('divides the feed at local midnight while keeping newest-first order', () => {
    const date = new Intl.DateTimeFormat('en', { dateStyle: 'long', timeZone: 'Asia/Taipei' });
    const byId = (id: string) => rows.find((r) => r.message.id === id)!;
    expect(messageDays(rows, date)).toEqual([
      { day: 'December 1, 2026', rows: [byId('4'), byId('3'), byId('2')] },
      { day: 'November 30, 2026', rows: [byId('1')] },
    ]);
  });
});

describe('project overview automations & goal copy', () => {
  const base: TaskAutomation = {
    threadId: 't1',
    threadTitle: 'Morning Greeting',
    text: 'Say good morning',
    repeat: { kind: 'daily', time: '09:00' },
    timeZone: 'Asia/Taipei',
    enabled: true,
  };

  it('formats automation states across scheduled, manual, event, finished, paused and trouble cases', () => {
    const nextRunAt = Date.UTC(2026, 11, 12, 1, 0); // 09:00 Asia/Taipei
    expect(taskAutomationState({ ...base, nextRunAt }, en, 'en')).toContain('09:00');
    expect(taskAutomationState({ ...base, repeat: { kind: 'weekly', days: [1, 3, 5], time: '09:00' }, nextRunAt }, en, 'en')).toContain(
      '09:00',
    );
    expect(taskAutomationState({ ...base, repeat: { kind: 'interval', hours: 6 }, nextRunAt }, en, 'en')).toContain('next ');
    expect(taskAutomationState({ ...base, enabled: false }, en, 'en')).toBe(en.schedule.paused);
    expect(taskAutomationState({ ...base, repeat: { kind: 'manual' }, enabled: true }, en, 'en')).toBe(en.schedule.manualState);
    expect(taskAutomationState({ ...base, repeat: { kind: 'manual' }, enabled: false }, en, 'en')).toBe(en.schedule.paused);
    expect(
      taskAutomationState({ ...base, repeat: { kind: 'event', triggers: [{ source: 'file', pattern: '*.md' }] }, enabled: true }, en, 'en'),
    ).toBe(en.taskGroup.automationActive);
    expect(
      taskAutomationState(
        { ...base, repeat: { kind: 'event', triggers: [{ source: 'file', pattern: '*.md' }] }, enabled: false },
        en,
        'en',
      ),
    ).toBe(en.schedule.paused);
    expect(
      taskAutomationState(
        { ...base, repeat: { kind: 'event', triggers: [{ source: 'file', pattern: '*.md' }] }, enabled: true, watchError: true },
        en,
        'en',
      ),
    ).toBe(en.schedule.sidebar.watchError);
    for (const res of ['failed', 'missed', 'skipped'] as const) {
      expect(taskAutomationState({ ...base, lastResult: res }, en, 'en')).toBe(en.schedule.sidebar.problem(en.schedule.results[res]));
    }
    expect(taskAutomationState({ ...base, nextRunAt, lastResult: 'sent' }, en, 'en')).toContain('09:00');
    expect(taskAutomationState({ ...base, nextRunAt, lastResult: 'queued' }, en, 'en')).toContain('09:00');
    expect(taskAutomationState({ ...base, repeat: { kind: 'once', at: 5000 }, enabled: false, lastRunAt: 5000 }, en, 'en')).toBe(
      en.schedule.finished,
    );
    expect(taskAutomationState({ ...base, repeat: { kind: 'once', at: 5000 }, enabled: false, lastRunAt: 4000 }, en, 'en')).toBe(
      en.schedule.paused,
    );
  });

  it('guides users to describe outcomes, files and schedules instead of asking for a sentence or two', () => {
    expect(zhTW.taskGroup.goalHelp).not.toContain('一兩句話');
    expect(zhTW.taskGroup.noGoal).not.toContain('一兩句話');
    expect(en.taskGroup.goalHelp.toLowerCase()).not.toContain('sentence or two');
    expect(en.taskGroup.noGoal.toLowerCase()).not.toContain('sentence or two');
    expect(withLang('zh-TW', () => serverT().taskGoalRequired)).not.toContain('一兩句話');
    expect(withLang('en', () => serverT().taskGoalRequired).toLowerCase()).not.toContain('sentence or two');
    expect(zhTW.taskGroup.start.review.hint).toContain('編輯調整');
    expect(en.taskGroup.start.review.hint.toLowerCase()).toContain('edit');
  });

  it('autoTeam honors an explicit project permission level and leadReview default', () => {
    expect(autoTeam(['/tmp/p'], true, undefined, false).settings).toMatchObject({ permission: 'edit', approvals: 'auto' });
    expect(autoTeam(['/tmp/p'], true, undefined, false).settings.leadReview).toBeUndefined();
    expect(autoTeam(['/tmp/p'], true, undefined, false, 'read-only').settings).toMatchObject({ permission: 'read-only' });
    expect(autoTeam(['/tmp/p'], true, undefined, false, 'edit').settings.approvals).toBeUndefined();
    expect(autoTeam(['/tmp/p'], true, undefined, false, 'full').settings).toMatchObject({ permission: 'full' });
    expect(autoTeam(['/tmp/p'], true, undefined, false, 'auto', true).settings.leadReview).toBe(true);
    expect(autoTeam(['/tmp/p'], true, undefined, false, 'read-only', false).settings.leadReview).toBeUndefined();
  });

  it('restricts group-to-project start choices to review or manual when the group already has conversations', () => {
    expect(projectStartOptions(false)).toEqual(['clarify', 'review', 'auto', 'manual']);
    expect(projectStartOptions(true)).toEqual(['review', 'manual']);
    expect(normalizeProjectStart('review', false)).toBe('review');
    expect(normalizeProjectStart('clarify', false)).toBe('clarify');
    expect(normalizeProjectStart('auto', false)).toBe('auto');
    expect(normalizeProjectStart('manual', false)).toBe('manual');
    expect(normalizeProjectStart('review', true)).toBe('review');
    expect(normalizeProjectStart('clarify', true)).toBe('review');
    expect(normalizeProjectStart('auto', true)).toBe('review');
    expect(normalizeProjectStart('manual', true)).toBe('manual');
  });

  it('defaults project task review to auto, puts auto before manual, and labels lead-adjustment messages clearly', () => {
    expect(TASK_REVIEWS).toEqual(['auto', 'manual']);
    expect(emptyProjectDraft.review).toBe('auto');
    const rows = messageRows(
      [
        {
          id: 'm-lead',
          seq: 1,
          from: { threadId: ADJUSTMENT_LEAD_SENDER, title: 'Lead member', name: 'Lead' },
          to: { threadId: 't1', title: 'API' },
          text: 'Finish the handoff',
          createdAt: 1000,
        },
      ],
      (id) => (id === 't1' ? 'API' : undefined),
      en.taskGroup,
    );
    expect(rows[0]).toMatchObject({ sender: en.taskGroup.toLead, agent: '', recipient: 'API' });
  });

  it('folds project home goals only past 5 lines and exposes bilingual Show full goal / collapse labels', () => {
    expect(PROJECT_GOAL_FOLD_LINES).toBe(5);
    const lh = 26.25; // 15px * 1.75
    // 1 to 5 lines (including small subpixel rounding) do not fold.
    expect(projectGoalExceedsLines(0, lh)).toBe(false);
    expect(projectGoalExceedsLines(lh, lh)).toBe(false);
    expect(projectGoalExceedsLines(lh * 5, lh)).toBe(false);
    expect(projectGoalExceedsLines(lh * 5 + 2, lh)).toBe(false);
    // 6+ lines exceed the 5-line threshold.
    expect(projectGoalExceedsLines(lh * 6, lh)).toBe(true);
    expect(projectGoalExceedsLines(lh * 10, lh)).toBe(true);
    // Invalid dimensions never fold.
    expect(projectGoalExceedsLines(200, 0)).toBe(false);
    expect(projectGoalExceedsLines(200, lh, 0)).toBe(false);

    // Folding & toggle visibility truth table.
    expect(projectGoalFolds(false, true, false)).toBe(false);
    expect(projectGoalFolds(true, false, false)).toBe(false);
    expect(projectGoalFolds(true, true, false)).toBe(true);
    expect(projectGoalFolds(true, true, true)).toBe(false);
    expect(projectGoalShowsToggle(false, true)).toBe(false);
    expect(projectGoalShowsToggle(true, false)).toBe(false);
    expect(projectGoalShowsToggle(true, true)).toBe(true);

    // Bilingual labels exist and match member-reply pattern.
    expect(zhTW.taskGroup.showFullGoal).toBe('顯示完整目標');
    expect(zhTW.taskGroup.collapseGoal).toBe('收合目標');
    expect(en.taskGroup.showFullGoal).toBe('Show full goal');
    expect(en.taskGroup.collapseGoal).toBe('Show less');
  });

  it('centers the Project adjustments jump whenever the panel fits and stops re-centering once the user interacts', () => {
    expect(adjustmentJumpAlign(180, 640)).toBe('center');
    expect(adjustmentJumpAlign(640, 640)).toBe('center');
    expect(adjustmentJumpAlign(720, 640)).toBe('start');
    expect(adjustmentJumpAlign(0, 640)).toBe('start');
    expect(adjustmentJumpAlign(180, 0)).toBe('start');

    expect(adjustmentJumpFollowsResize(false, false)).toBe(true);
    expect(adjustmentJumpFollowsResize(true, false)).toBe(false);
    expect(adjustmentJumpFollowsResize(false, true)).toBe(false);
    expect(adjustmentJumpFollowsResize(true, true)).toBe(false);
  });

  it('parses and formats #/task/<id>/pending/<seq> routes and auto-expands pending to-user messages past the preview slice', () => {
    expect(routeFromHash('#/task/proj-1/pending/42')).toEqual({ page: 'task', id: 'proj-1', section: 'pending', pendingSeq: 42 });
    expect(routeFromHash('#/task/proj%2F1/pending/7')).toEqual({ page: 'task', id: 'proj/1', section: 'pending', pendingSeq: 7 });
    expect(routeFromHash('#/task/proj-1/pending')).toEqual({ page: 'task', id: 'proj-1', section: 'pending' });
    // Non-positive, unsafe-integer, or malformed seq falls back to project root without throwing.
    expect(routeFromHash('#/task/proj-1/pending/0')).toEqual({ page: 'task', id: 'proj-1' });
    expect(routeFromHash('#/task/proj-1/pending/99999999999999999999999')).toEqual({ page: 'task', id: 'proj-1' });
    expect(routeFromHash('#/task/proj-1/pending/abc')).toEqual({ page: 'task', id: 'proj-1' });

    expect(hashFor({ page: 'task', id: 'proj/1', section: 'pending', pendingSeq: 42 })).toBe('#/task/proj%2F1/pending/42');
    expect(hashFor({ page: 'task', id: 'proj-1', section: 'pending' })).toBe('#/task/proj-1/pending');
    expect(hashFor({ page: 'task', id: 'proj-1', section: 'pending', pendingSeq: 0 })).toBe('#/task/proj-1/pending');

    const msgs = [{ seq: 10 }, { seq: 11 }, { seq: 12 }, { seq: 13 }, { seq: 14 }];
    expect(pendingMessagesExpanded(msgs, undefined, false, 3)).toBe(false);
    expect(pendingMessagesExpanded(msgs, 12, false, 3)).toBe(false);
    expect(pendingMessagesExpanded(msgs, 13, false, 3)).toBe(true);
    expect(pendingMessagesExpanded(msgs, 14, false, 3)).toBe(true);
    expect(pendingMessagesExpanded(msgs, 99, false, 3)).toBe(false);
    expect(pendingMessagesExpanded(msgs, undefined, true, 3)).toBe(true);
  });
});
