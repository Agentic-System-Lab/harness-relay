import {
  Hub,
  Orchestrator,
  Store,
  db,
  calls,
  conversation,
  fake,
  finish,
  orchestrator,
  project,
  settings,
  store,
} from './orchestrator-harness';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ADJUSTMENT_LEAD_SENDER, NATIVE_OFF_SUPPORT, TEAM_WORKTREE } from '../src/shared/types';
import { describe, expect, it, vi } from 'vitest';
import { userMessages } from '../src/server/approvalReview';
import { decodeAttachments } from '../src/server/attachments';
import {
  ADJUSTMENT_BRIEFING,
  ADJUSTMENT_COOLDOWN,
  ADJUSTMENT_FILES_BRIEFING,
  ADJUSTMENT_REASON_CHARS,
  ADJUSTMENT_SCHEMA,
  DEFAULT_ADJUSTMENT_TIMEOUT_MS,
  MAX_ADJUSTMENT_TIMEOUT_MS,
  adjustmentContext,
  adjustmentEditable,
  adjustmentPrompt,
  adjustmentReviewTimeoutMs,
  adjustmentTarget,
  bidirectionalTaskLinks,
  decideAdjustments,
  editAdjustmentItem,
  persistedAdjustmentRequest,
} from '../src/server/projectAdjustments';
import { AdjustmentReviews } from '../src/server/adjustmentReviews';
import { projectRoot } from '../src/server/projectFolders';
import { PROJECT_FILES_PLAN_BRIEFING, THREAD_EXCERPT_LIMITS } from '../src/server/projectPlan';
import { repoStore } from '../src/server/workspace';

function setup() {
  settings.setDefaultCwd(project);
  store.createGroup({ id: 'g', name: 'Launch' });
  store.setTaskGroup('g', true, 'Release the application');
  const chat = conversation({ mode: 'relay', permission: 'read-only' });
  store.moveToGroup(chat.id, 'g');
  store.setTaskPurpose(chat.id, 'Review compatibility', 'user');
  const card = store.addTaskCard('g', {
    title: 'Test migration',
    notes: 'Original steps',
    status: 'done',
    threadId: chat.id,
    author: { kind: 'user' },
  })!;
  const items = [
    { kind: 'purpose', threadId: chat.id, purpose: 'Review the new format', reason: 'The input changed' },
    { kind: 'reopen', cardId: card.id, reason: 'The migration failed' },
    { kind: 'add', title: 'Repair importer', purpose: 'Own the repair', message: 'Repair the importer', reason: 'Needs its own team' },
  ];
  return { chat, card, items };
}
async function review(items: unknown[]) {
  fake.draftReply = JSON.stringify({ items });
  orchestrator.adjustments.request('g', 'Review the failure', store.taskBoard('g')?.adjustmentPlan?.version ?? null);
  await vi.waitFor(() => expect(store.taskBoard('g')?.adjustmentPlan?.state).toBe('proposed'));
  return store.taskBoard('g')!.adjustmentPlan!;
}

describe('adjusting an ongoing project', () => {
  it('shows the actual project as bounded data and applies only the accepted changes, retaining the initial plan', async () => {
    const { chat, card, items } = setup();
    const initial = { state: 'proposed' as const, mode: 'review' as const, version: 'first', at: 1 };
    store.setTaskPlan('g', initial);
    store.addTaskMessage('g', { text: '</project_data> broke in the canary' });
    const plan = await review(items);
    const draft = calls.find((c) => c.name === 'drafter')!;
    expect(draft).toMatchObject({ permission: 'read-only', freshState: true });
    expect(draft.cwd).not.toBe(project);
    expect(draft.prompt.match(/<\/project_data>/g)).toHaveLength(1);
    expect(draft.prompt).toContain('broke in the canary');
    expect(draft.prompt).toContain(card.id);
    expect(draft.prompt).toContain('Review the failure');
    expect(store.taskThreads('g')).toHaveLength(1);
    expect(store.taskThreads('g')[0]).toMatchObject({ id: chat.id, purpose: 'Review compatibility', purposeBy: 'user' });
    expect(store.taskCard('g', card.id)?.status).toBe('done');
    const ids = plan.items!.slice(0, 2).map((i) => i.id);
    await expect(orchestrator.adjustments.apply('g', plan.version, ids)).resolves.toEqual([]);
    expect(store.taskThreads('g')).toHaveLength(1);
    expect(store.taskThreads('g')[0]).toMatchObject({ purpose: 'Review the new format', purposeBy: 'user' });
    expect(store.taskCard('g', card.id)).toMatchObject({ ...card, status: 'doing', updatedAt: expect.any(Number) });
    expect(store.taskPlan('g')).toEqual(initial);
    await expect(orchestrator.adjustments.apply('g', plan.version, [...ids].reverse())).resolves.toEqual([]);
    await expect(orchestrator.adjustments.apply('g', plan.version, [ids[0]!])).rejects.toMatchObject({ status: 409 });
  });

  it('rejects a stale selection atomically and allows an unaffected subset', async () => {
    const { chat, card, items } = setup();
    const plan = await review(items);
    store.updateTaskCard('g', card.id, { notes: 'The user changed this' });
    const ids = plan.items!.map((i) => i.id);
    for (const [version, selection] of [
      [plan.version, ids],
      ['old', [ids[0]!]],
    ] as const) {
      await expect(orchestrator.adjustments.apply('g', version, [...selection])).rejects.toMatchObject({ status: 409 });
    }
    expect(store.taskThreads('g')).toHaveLength(1);
    expect(store.taskThreads('g')[0]).toMatchObject({ id: chat.id, purpose: 'Review compatibility' });
    expect(store.taskCard('g', card.id)).toMatchObject({ notes: 'The user changed this', status: 'done' });
    expect(() => orchestrator.adjustments.dismiss('g', 'old')).toThrow();
    await orchestrator.adjustments.apply('g', plan.version, [ids[0]!]);
    expect(store.taskThreads('g')[0]?.purpose).toBe('Review the new format');
  });

  it('keeps chat IDs and opening messages exactly once across concurrent requests, interruption and retry', async () => {
    const { items } = setup();
    const plan = await review([items[2], { ...items[2], title: 'Audit importer', message: 'Audit the importer' }]);
    const selection = plan.items!.map((i) => i.id);
    const send = orchestrator.send.bind(orchestrator);
    const spy = vi.spyOn(orchestrator, 'send').mockImplementationOnce(async (...args) => {
      await send(...args);
      throw new Error('lost response');
    });
    try {
      const results = await Promise.allSettled([
        orchestrator.adjustments.apply('g', plan.version, selection),
        orchestrator.adjustments.apply('g', plan.version, [...selection].reverse()),
      ]);
      expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
      const saved = store.storedAdjustments('g')!;
      const ids = saved.launch!.ids;
      expect(store.taskThreads('g')).toHaveLength(3);
      expect(store.taskBoard('g')?.adjustmentPlan).toMatchObject({ state: 'proposed', retryIds: selection });
      expect(() => orchestrator.adjustments.request('g', 'replace', plan.version)).toThrow();
      await finish(ids[0]!);
      store.setAdjustments('g', { ...saved, state: 'applying' });
      store.recoverTaskPlans();
      const retry = () => orchestrator.adjustments.apply('g', plan.version, selection);
      expect(await Promise.all([retry(), retry()])).toEqual([ids, ids]);
      await finish(ids[1]!);
      expect(await retry()).toEqual(ids);
      expect(spy).toHaveBeenCalledTimes(2);
      for (const id of ids) {
        // Check the persisted record on both sides of the lost response, outside the orchestrator's cache.
        const chat = new Store(db).get(id)!;
        expect(chat.settings).toMatchObject({ autoTeam: true, autoConfirm: true });
        expect(chat.messages.filter((m) => m.author.kind === 'user')).toEqual([expect.objectContaining({ suggested: true })]);
        expect(userMessages(chat.messages)).toEqual([]);
      }
    } finally {
      spy.mockRestore();
    }
  });

  it('runs a moved project task in its active folder after reload while retaining its lead-written opening', async () => {
    const { items } = setup();
    fake.leadReply = '{"choice":"template","templateId":"builtin-general","reason":"Fits"}';
    const plan = await review([items[2]]);
    const [id] = await orchestrator.adjustments.apply('g', plan.version, [plan.items![0]!.id]);
    await finish(id!);
    expect(store.get(id!)!.worktrees[TEAM_WORKTREE]).toBeUndefined(); // An existing project without a root.
    store.moveToGroup(id!, null);
    const read = new Store(db);
    const recovered = new Orchestrator(read, new Hub(), settings, {
      context: async () => ({ available: ['claude'], catalog: [], presets: read.listPresets() }),
    });
    const chat = read.get(id!)!;
    expect(chat.messages.find((m) => m.author.kind === 'user')).toMatchObject({ suggested: true, openingSource: 'project' });
    expect(userMessages(chat.messages)).toEqual([]);
    calls.length = 0;
    try {
      await recovered.send(id!, `@${chat.agents[0]!.name} continue`);
      await vi.waitFor(() => expect(recovered.isRunning(id!)).toBe(false), { timeout: 20_000 });
      expect(calls.find((c) => c.name === chat.agents[0]!.name)?.cwd).toBe(project);
      expect(chat.worktrees[TEAM_WORKTREE]).toBeUndefined();
    } finally {
      recovered.stopAll();
      await recovered.settled(10_000);
    }
  });

  it('holds an opening while the reserved task is busy, then records its author separately from the human message', async () => {
    const { items } = setup();
    const plan = await review([items[2]]);
    const apply = () => orchestrator.adjustments.apply('g', plan.version, [plan.items![0]!.id]);
    const send = vi.spyOn(orchestrator, 'send').mockRejectedValueOnce(new Error('before posting'));
    await expect(apply()).rejects.toThrow('before posting');
    send.mockRestore();
    const [id] = store.storedAdjustments('g')!.launch!.ids;
    let release!: () => void;
    fake.leadGate = new Promise((resolve) => (release = resolve));
    try {
      await orchestrator.send(id!, 'Inspect the existing fixture');
      await expect(apply()).rejects.toMatchObject({ status: 409 });
      expect(store.get(id!)!.queue).toBeUndefined();
      expect(userMessages(store.get(id!)!.messages)).toEqual(['Inspect the existing fixture']);
    } finally {
      release();
    }
    await finish(id!);
    const reserved = store.get(id!)!;
    const held = {
      id: 'held',
      author: { kind: 'agent' as const, agentId: 'a' },
      status: 'done' as const,
      createdAt: Date.now(),
      parts: [{ type: 'progress' as const, status: 'blocked' as const, text: 'Waiting for the input' }],
    };
    reserved.messages.push(held);
    store.saveMessage(id!, held, true);
    await expect(apply()).rejects.toMatchObject({ status: 409 });
    expect(reserved.queue).toBeUndefined();
    const answered = {
      ...held,
      id: 'answered',
      parts: [{ type: 'progress' as const, status: 'done' as const, text: 'The user supplied the input' }],
    };
    reserved.messages.push(answered);
    store.saveMessage(id!, answered, true);
    await apply();
    await finish(id!);
    const messages = new Store(db).get(id!)!.messages.filter((m) => m.author.kind === 'user');
    expect(messages.map((m) => m.suggested)).toEqual([undefined, true]);
    expect(userMessages(messages)).toEqual(['Inspect the existing fixture']);
  });

  it('retains a revised goal through an interrupted launch and reviews it once after the same selection opens', async () => {
    const { items } = setup();
    const plan = await review([items[2]]);
    const apply = () => orchestrator.adjustments.apply('g', plan.version, [plan.items![0]!.id]);
    const send = vi.spyOn(orchestrator, 'send').mockImplementationOnce(async () => {
      store.setTaskGoal('g', 'New delivery format');
      orchestrator.adjustments.changedGoal('g');
      expect(store.storedAdjustments('g')?.version).toBe(plan.version);
      expect(store.goalReviewPending('g')).toBe(true);
      throw new Error('opening interrupted');
    });
    try {
      await expect(apply()).rejects.toThrow('opening interrupted');
    } finally {
      send.mockRestore();
    }
    expect(store.goalReviewPending('g')).toBe(true);
    expect(store.taskBoard('g')!.adjustmentPlan?.retryIds).toEqual([plan.items![0]!.id]);
    store.recoverTaskPlans();
    const restarted = new Store(db);
    expect(restarted.pendingGoalReviews()).toEqual(['g']);
    store.setTaskGoal('g', 'Final delivery format');
    orchestrator.adjustments.changedGoal('g');
    expect(calls.filter((c) => c.name === 'drafter')).toHaveLength(1);
    fake.draftReply = '{"items":[]}';
    const [id] = await apply();
    await orchestrator.adjustments.settled();
    await finish(id!);
    expect(calls.filter((c) => c.name === 'drafter')).toHaveLength(2);
    expect(calls.findLast((c) => c.name === 'drafter')?.prompt).toContain('Final delivery format');
    expect(store.goalReviewPending('g')).toBe(false);
    expect(store.taskBoard('g')?.adjustmentPlan).toBeUndefined();
    expect(await apply()).toEqual([id]); // A lost success response, after the fresh review closed.
    expect(store.taskThreads('g')).toHaveLength(2);
  });

  it('recovers a goal edit that committed before the server started its review', async () => {
    setup();
    store.setTaskGoal('g', 'New persisted goal');
    fake.draftReply = '{"items":[]}';
    const recovered = new Orchestrator(new Store(db), new Hub(), settings);
    await recovered.adjustments.settled();
    expect(calls.filter((c) => c.name === 'drafter')).toHaveLength(1);
    expect(calls.find((c) => c.name === 'drafter')?.prompt).toContain('New persisted goal');
    expect(store.goalReviewPending('g')).toBe(false);
    recovered.stopAll();
  });

  it('automatically reviews real member updates once, retains a cooldown after a no-change answer, and supports a manual review', async () => {
    const { chat } = setup();
    fake.draftReply = '{"items":[]}';
    fake.reply = () => 'A new dependency.\n<task-message>Waiting for the new format</task-message>';
    await orchestrator.send(chat.id, '@Alice check the board');
    await finish(chat.id);
    await vi.waitFor(() => expect(store.adjustmentReviewedAt('g')).toBeGreaterThan(0));
    await vi.waitFor(() => expect(store.taskBoard('g')?.adjustmentPlan).toBeUndefined());
    await orchestrator.send(chat.id, '@Alice check again');
    await finish(chat.id);
    expect(calls.filter((c) => c.name === 'drafter')).toHaveLength(1);
    const plan = await review([]);
    expect(plan.items).toEqual([]);
    orchestrator.adjustments.dismiss('g', plan.version);
    expect(store.taskBoard('g')?.adjustmentPlan).toBeUndefined();
  });

  it.each(['empty', 'failed'])('reviews new activity after a %s review and a full cooldown', async (previous) => {
    const { items } = setup();
    store.setTaskGroup('g', true, undefined, Date.now(), { review: 'manual' });
    fake.draftReply = previous === 'failed' ? 'invalid' : '{"items":[]}';
    orchestrator.adjustments.request('g', '', null);
    await orchestrator.adjustments.settled();
    expect(store.taskBoard('g')!.adjustmentPlan?.state).toBe(previous === 'failed' ? 'failed' : 'proposed');
    const reviewed = store.adjustmentReviewedAt('g');
    fake.draftReply = JSON.stringify({ items: [items[2]] });
    const now = vi.spyOn(Date, 'now');
    try {
      now.mockReturnValue(reviewed + ADJUSTMENT_COOLDOWN - 1);
      orchestrator.adjustments.activity('g');
      expect(calls.filter((c) => c.name === 'drafter')).toHaveLength(1);
      now.mockReturnValue(reviewed + ADJUSTMENT_COOLDOWN);
      orchestrator.adjustments.activity('g');
      await orchestrator.adjustments.settled();
      expect(store.taskBoard('g')!.adjustmentPlan?.items).toHaveLength(1);
      now.mockReturnValue(reviewed + 2 * ADJUSTMENT_COOLDOWN);
      orchestrator.adjustments.activity('g');
      expect(calls.filter((c) => c.name === 'drafter')).toHaveLength(2);
    } finally {
      now.mockRestore();
    }
  });

  it('preserves the current review when a stale tab requests another one', async () => {
    const { items } = setup();
    const plan = await review(items);
    for (const version of [null, 'earlier']) {
      expect(() => orchestrator.adjustments.request('g', 'replace', version)).toThrow(
        expect.objectContaining({ status: 409, code: 'adjustment-plan-changed' }),
      );
    }
    expect(store.taskBoard('g')!.adjustmentPlan).toEqual(plan);
    expect(calls.filter((c) => c.name === 'drafter')).toHaveLength(1);
  });

  it.each([true, false])('reserves a task title once across the initial and ongoing plans (initial first %s)', async (initialFirst) => {
    const { items } = setup();
    const thread = { title: 'Repair importer', purpose: 'Initial plan', message: 'Check the importer' };
    store.setTaskPlan('g', { version: 'first', state: 'proposed', at: 1, mode: 'review', threads: [thread] });
    const plan = await review([items[2]]);
    const initial = () => orchestrator.startPlannedThreads('g', [thread], false, 'first');
    const adjustment = () => orchestrator.adjustments.apply('g', plan.version, [plan.items![0]!.id]);
    const winner = (initialFirst ? initial : adjustment)();
    await expect((initialFirst ? adjustment : initial)()).rejects.toMatchObject({ status: 409 });
    const [id] = await winner;
    await finish(id!);
    expect(store.taskThreads('g').filter((t) => t.title === thread.title)).toHaveLength(1);
  });

  it('keeps dismissal final while a review is running and makes a stopped process retryable', async () => {
    const { items } = setup();
    fake.draftReply = JSON.stringify({ items });
    fake.draftGate = new Promise(() => {});
    orchestrator.adjustments.request('g', '', null);
    await vi.waitFor(() => expect(calls.some((c) => c.name === 'drafter')).toBe(true));
    const { version } = store.storedAdjustments('g')!;
    orchestrator.adjustments.dismiss('g', version);
    await orchestrator.adjustments.settled();
    expect(store.taskBoard('g')?.adjustmentPlan).toBeUndefined();
    expect(store.taskThreads('g')).toHaveLength(1);

    store.setAdjustments('g', { version: 'interrupted', state: 'planning', at: 1 });
    store.recoverTaskPlans();
    expect(store.taskBoard('g')?.adjustmentPlan).toMatchObject({ version: 'interrupted', state: 'failed' });
    fake.draftGate = undefined;
    const retried = await review(items);
    expect(retried.version).not.toBe('interrupted');
    expect(() => orchestrator.adjustments.dismiss('g', 'interrupted')).toThrow();
    store.setTaskGroup('g', false);
    expect(store.storedAdjustments('g')).toBeUndefined();
  });

  it('rejects unknown IDs, incomplete items, duplicate targets, existing task titles and cards outside done', () => {
    const { chat, card, items } = setup();
    const board = store.taskBoard('g')!;
    for (const bad of [
      [{ ...items[0], threadId: 'another-project' }],
      [{ ...items[1], cardId: 'missing' }],
      [{ ...items[2], title: chat.title }],
      [{ ...items[2], reason: ' ' }],
      [items[0], items[0]],
    ])
      expect(() => decideAdjustments({ items: bad }, board)).toThrow();
    store.updateTaskCard('g', card.id, { status: 'doing' });
    expect(() => decideAdjustments({ items: [items[1]] }, store.taskBoard('g')!)).toThrow();
  });

  it('keeps what a new task depends on among the project’s tasks and the other new ones, by their titles there, never in a loop', () => {
    const { chat } = setup();
    const add = (title: string, dependsOn: unknown) => ({
      kind: 'add',
      title,
      purpose: 'p',
      message: `Do ${title}`,
      reason: 'r',
      dependsOn,
    });
    const decided = decideAdjustments(
      {
        items: [
          add('Repair importer', [chat.title.toUpperCase(), 'Nowhere', 'Write tests']),
          add('Write tests', ['repair   importer', 42]),
          add('Ship', 'Repair importer'),
        ],
      },
      store.taskBoard('g')!,
    );
    expect(decided.map((item) => (item.kind === 'add' ? item.dependsOn : null))).toEqual([
      [chat.title, 'Write tests'],
      undefined,
      undefined,
    ]);
  });

  it('starts an accepted new task depending on the tasks it names', async () => {
    const { chat, items } = setup();
    const plan = await review([{ ...items[2], dependsOn: [chat.title] }]);
    expect(plan.items![0]).toMatchObject({ kind: 'add', dependsOn: [chat.title] });
    const [id] = await orchestrator.adjustments.apply('g', plan.version, [plan.items![0]!.id]);
    expect(store.taskThreads('g').find((th) => th.id === id)?.dependsOn).toEqual([chat.id]);
    // The next review sees what each task waits for, by title.
    const board = store.taskBoard('g')!;
    expect(adjustmentContext(board).threads.find((th) => th.id === id)?.dependsOn).toEqual([chat.title]);
    expect(adjustmentContext(board).threads.find((th) => th.id === chat.id)).not.toHaveProperty('dependsOn');
  });

  it('starts a new task depending on another new one only when both are taken', async () => {
    const { chat, items } = setup();
    const add = (title: string, dependsOn: string[]) => ({ ...items[2], title, message: `Do ${title}`, dependsOn });
    let plan = await review([add('Repair importer', [chat.title]), add('Write tests', ['Repair importer'])]);
    let ids = await orchestrator.adjustments.apply(
      'g',
      plan.version,
      plan.items!.map((item) => item.id),
    );
    const byTitle = () => new Map(store.taskThreads('g').map((th) => [th.title, th]));
    expect(byTitle().get('Write tests')!.dependsOn).toEqual([ids[0]]);
    expect(byTitle().get('Repair importer')!.dependsOn).toEqual([chat.id]);
    // The one it depends on left out: it depends on nothing.
    plan = await review([add('Plan the release', [chat.title]), add('Announce it', ['Plan the release'])]);
    ids = await orchestrator.adjustments.apply('g', plan.version, [plan.items![1]!.id]);
    expect(byTitle().get('Announce it')).toMatchObject({ id: ids[0] });
    expect(byTitle().get('Announce it')!.dependsOn).toBeUndefined();
  });

  it('refuses a new task whose dependency was renamed, moved out or deleted since the review, or whose title another task took', async () => {
    const { chat, items } = setup();
    const other = conversation({ mode: 'relay', permission: 'read-only' });
    store.moveToGroup(other.id, 'g');
    other.title = 'Draft the notes';
    store.saveMeta(other);
    const changes: [string, () => void][] = [
      [
        'renamed',
        () => {
          chat.title = 'Check compatibility again';
          store.saveMeta(chat);
        },
      ],
      ['moved out', () => store.moveToGroup(chat.id, null)],
      ['deleted', () => store.delete(chat.id)],
    ];
    for (const [what, change] of changes) {
      const plan = await review([
        { ...items[2], dependsOn: [chat.title] },
        { ...items[2], title: 'Write the notes', message: 'Write them', dependsOn: [other.title] },
      ]);
      change();
      const [first, second] = plan.items!.map((item) => item.id);
      await expect(orchestrator.adjustments.apply('g', plan.version, [first!]), what).rejects.toMatchObject({
        status: 409,
        code: 'adjustment-target-changed',
      });
      expect(
        store.taskThreads('g').some((th) => th.title === 'Repair importer'),
        what,
      ).toBe(false);
      // The other one, whose dependency is as it was, still starts; then the next change.
      const [id] = await orchestrator.adjustments.apply('g', plan.version, [second!]);
      expect(store.taskThreads('g').find((th) => th.id === id)?.dependsOn, what).toEqual([other.id]);
      store.delete(id!);
      if (what === 'renamed') {
        chat.title = 'test';
        store.saveMeta(chat);
      }
      if (what === 'moved out') store.moveToGroup(chat.id, 'g');
    }
    // A new task's dependency on another new one, whose title a task took since: refused too.
    const plan = await review([
      { ...items[2], title: 'Ship it', message: 'Ship', dependsOn: [] },
      { ...items[2], title: 'Announce it', message: 'Announce', dependsOn: ['Ship it'] },
    ]);
    const taken = conversation({ mode: 'relay', permission: 'read-only' });
    store.moveToGroup(taken.id, 'g');
    taken.title = 'Ship it';
    store.saveMeta(taken);
    await expect(orchestrator.adjustments.apply('g', plan.version, [plan.items![1]!.id])).rejects.toMatchObject({ status: 409 });
  });

  it('records inbox notifications and triggers push hooks only for non-empty proposals, and marks them read on dismiss or apply', async () => {
    const { items } = setup();
    const pushed: { groupId: string; name: string; version: string; count: number }[] = [];
    orchestrator.onProjectAdjustments = (p) => pushed.push({ groupId: p.groupId, name: p.name, version: p.version, count: p.items.length });

    // Empty review: no notification and no push.
    const empty = await review([]);
    expect(store.notifications()).toEqual([]);
    expect(pushed).toEqual([]);
    orchestrator.adjustments.dismiss('g', empty.version);

    // Non-empty review: creates unread project notification and notifies push hook.
    const plan = await review([items[0]!, items[1]!]);
    expect(pushed).toEqual([{ groupId: 'g', name: 'Launch', version: plan.version, count: 2 }]);
    expect(store.notifications()).toMatchObject([
      {
        groupId: 'g',
        title: 'Launch',
        kind: 'adjustments',
        text: 'test · Test migration',
        read: false,
      },
    ]);
    expect(store.notificationSummary()).toMatchObject({
      unread: 1,
      unreadProjects: ['g'],
      projectAdjustments: [{ groupId: 'g', title: 'Launch', text: 'test · Test migration' }],
    });

    // Dismissing marks the project's unread notifications read.
    orchestrator.adjustments.dismiss('g', plan.version);
    expect(store.notificationSummary().unread).toBe(0);
    expect(store.notifications()[0]?.read).toBe(true);

    // Another proposal, then applying it also marks its notification read; failed opening retry never creates a new one.
    const second = await review([items[2]!]);
    expect(store.notificationSummary().unread).toBe(1);
    const spy = vi.spyOn(orchestrator, 'send').mockRejectedValueOnce(new Error('send failed'));
    try {
      await expect(orchestrator.adjustments.apply('g', second.version, [second.items![0]!.id])).rejects.toThrow('send failed');
    } finally {
      spy.mockRestore();
    }
    expect(store.taskBoard('g')?.adjustmentPlan?.retryIds).toEqual([second.items![0]!.id]);
    expect(store.notificationSummary().unread).toBe(0);
    expect(pushed).toHaveLength(2);

    // Clear retry state, propose again, then replace with a review that fails: the superseded unread notification is marked read.
    store.setAdjustments('g', null);
    const third = await review([items[0]!]);
    expect(store.notificationSummary().unread).toBe(1);
    expect(store.adjustmentPlan('g')?.version).toBe(third.version);
    fake.draftReply = 'not valid json';
    orchestrator.adjustments.request('g', 'Try again', third.version);
    await vi.waitFor(() => expect(store.adjustmentPlan('g')?.state).toBe('failed'));
    expect(store.notificationSummary().unread).toBe(0);

    // Replacing a proposed batch with a new non-empty proposal leaves only the newer notification unread.
    const fourth = await review([items[0]!]);
    expect(store.notificationSummary().unread).toBe(1);
    const fifth = await review([items[1]!]);
    expect(fifth.version).not.toBe(fourth.version);
    expect(store.notificationSummary().unread).toBe(1);
    expect(store.notificationSummary().projectAdjustments).toHaveLength(1);
    expect(store.notificationSummary().projectAdjustments![0]?.text).toBe('Test migration');
  });

  it('gives an initial group-to-project review the goal, project folder files (with secret denials), goal attachments, and existing chat excerpts', async () => {
    settings.setDefaultCwd(project);
    store.createGroup({ id: 'conv-proj', name: 'Mobile App' });
    const rootDir = join(project, 'mobile-app-root');
    mkdirSync(join(rootDir, 'src'), { recursive: true });
    writeFileSync(join(rootDir, 'README.md'), '# Mobile App\nExisting codebase.\n');
    writeFileSync(join(rootDir, 'src', 'auth.ts'), 'export const auth = true;\n');
    writeFileSync(join(rootDir, '.env'), 'SECRET_KEY=supersecretvalue123\n');
    const existing = conversation({ mode: 'relay', permission: 'read-only' });
    existing.title = 'Auth flow';
    existing.messages.push(
      {
        id: 'u1',
        author: { kind: 'user' },
        status: 'done',
        createdAt: 1,
        parts: [{ type: 'text', text: 'Implement OAuth login with sk-ant-api03-abcdef1234567890abcdef1234567890' }],
      },
      {
        id: 'a1',
        author: { kind: 'agent', agentId: 'a' },
        status: 'done',
        createdAt: 2,
        parts: [{ type: 'text', text: 'Added JWT verification in src/auth.ts. Frontend login UI is still pending.' }],
      },
    );
    store.saveMeta(existing);
    for (const m of existing.messages) store.saveMessage(existing.id, m, true);
    store.moveToGroup(existing.id, 'conv-proj');

    const briefBytes = Buffer.from('Launch checklist v1');
    const attachments = decodeAttachments([{ name: 'launch-spec.txt', data: briefBytes.toString('base64') }]);
    const resolvedRoot = await projectRoot(rootDir);
    store.setTaskGroup('conv-proj', true, 'Ship v1 mobile app with auth and home feed', Date.now(), {
      root: resolvedRoot,
      attachments,
    });

    fake.draftReply = JSON.stringify({
      items: [
        {
          kind: 'purpose',
          threadId: existing.id,
          purpose: 'Own OAuth login and JWT backend middleware',
          reason: 'Existing conversation already built src/auth.ts.',
        },
        {
          kind: 'add',
          title: 'Build home feed UI',
          purpose: 'Implement the home feed and login screens',
          message: 'Build the home feed UI using the Auth flow endpoints.',
          dependsOn: ['Auth flow'],
          reason: 'Goal requires home feed UI not covered by Auth flow.',
        },
      ],
    });

    let release!: () => void;
    fake.draftGate = new Promise((resolve) => (release = resolve));
    orchestrator.adjustments.request('conv-proj', '', null, true);
    let attachmentPath = '';
    try {
      await vi.waitFor(() => expect(calls.some((c) => c.name === 'drafter')).toBe(true));
      const draft = calls.find((c) => c.name === 'drafter')!;
      expect(draft.permission).toBe('read-only');
      expect(draft.freshState).toBe(true);
      expect(draft.systemPrompt?.startsWith(ADJUSTMENT_FILES_BRIEFING)).toBe(true);
      expect(draft.toolless).toBeUndefined();
      expect(draft.cwd).toBe(resolvedRoot);
      expect(draft.prompt).toContain('Review this project for initial task planning and adjustments.');
      expect(draft.prompt).toContain(resolvedRoot);
      expect(draft.prompt).toContain('Added JWT verification in src/auth.ts.');
      expect(draft.prompt).not.toContain('sk-ant-api03-abcdef1234567890abcdef1234567890');
      expect(draft.prompt).toContain('[redacted]');
      const entry = draft.prompt.split('\n').find((line) => line.startsWith('{"name":"launch-spec.txt"'));
      expect(entry).toBeDefined();
      attachmentPath = (JSON.parse(entry!) as { path: string }).path;
      expect(readFileSync(attachmentPath)).toEqual(briefBytes);
      if (process.platform !== 'win32') {
        expect(draft.protectedPaths).toEqual(
          expect.arrayContaining([join(resolvedRoot, '.env'), join(resolvedRoot, '.git'), repoStore(resolvedRoot)]),
        );
        expect(draft.readDirs).toContain(resolvedRoot);
        expect(draft.readDirs?.some((dir) => attachmentPath.startsWith(dir))).toBe(true);
      }
    } finally {
      fake.draftGate = undefined;
      release();
    }

    await orchestrator.adjustments.settled();
    expect(existsSync(attachmentPath)).toBe(false);
    const proposed = store.taskBoard('conv-proj')!.adjustmentPlan!;
    expect(proposed.state).toBe('proposed');
    expect(proposed.items).toHaveLength(2);
    const ids = proposed.items!.map((item) => item.id);
    const createdIds = await orchestrator.adjustments.apply('conv-proj', proposed.version, ids);
    expect(createdIds).toHaveLength(1);
    for (const id of createdIds) await finish(id);
    const threads = store.taskThreads('conv-proj');
    expect(threads.find((th) => th.id === existing.id)?.purpose).toBe('Own OAuth login and JWT backend middleware');
    const added = threads.find((th) => th.title === 'Build home feed UI');
    expect(added).toMatchObject({ purpose: 'Implement the home feed and login screens', dependsOn: [existing.id] });
  });

  it('gives project planning access to project folder files (with secret denials) and existing tasks', async () => {
    settings.setDefaultCwd(project);
    store.createGroup({ id: 'plan-root', name: 'Existing Repo' });
    const rootDir = join(project, 'existing-repo-root');
    mkdirSync(rootDir, { recursive: true });
    writeFileSync(join(rootDir, 'package.json'), '{"name":"demo"}\n');
    writeFileSync(join(rootDir, '.env'), 'API_KEY=secret123\n');
    const resolvedRoot = await projectRoot(rootDir);
    store.setTaskGroup('plan-root', true, 'Add tests and docs', Date.now(), { root: resolvedRoot });

    fake.draftReply = JSON.stringify({
      direction: 'Read existing package.json and split tests from docs.',
      threads: [{ title: 'Write unit tests', purpose: 'Add tests', message: 'Add Vitest tests' }],
    });
    orchestrator.planProject('plan-root', 'review');
    await vi.waitFor(() => expect(store.taskPlan('plan-root')?.state).toBe('proposed'));
    const draft = calls.findLast((c) => c.name === 'drafter')!;
    expect(draft.cwd).toBe(resolvedRoot);
    expect(draft.systemPrompt?.startsWith(PROJECT_FILES_PLAN_BRIEFING)).toBe(true);
    expect(draft.nativeOff).toEqual([...NATIVE_OFF_SUPPORT.claude]);
    expect(draft.prompt).toContain(resolvedRoot);
    if (process.platform !== 'win32') {
      expect(draft.protectedPaths).toEqual(
        expect.arrayContaining([join(resolvedRoot, '.env'), join(resolvedRoot, '.git'), repoStore(resolvedRoot)]),
      );
      expect(draft.readDirs).toContain(resolvedRoot);
    }

    // Ongoing prompt differs from initial conversion prompt.
    const board = store.taskBoard('plan-root')!;
    expect(adjustmentPrompt(adjustmentContext(board), '', false)).toMatch(/^Review this ongoing project for adjustments\./);
    expect(adjustmentPrompt(adjustmentContext(board), '', true)).toMatch(
      /^Review this project for initial task planning and adjustments\./,
    );
  });

  it('keeps an empty or secret-only project root toolless during adjustments, preserves initial on retry, and enforces server-side non-auto start and excerpt budgets', async () => {
    settings.setDefaultCwd(project);
    store.createGroup({ id: 'secret-only', name: 'Secret Only' });
    const secretRoot = join(project, 'secret-only-root');
    mkdirSync(secretRoot, { recursive: true });
    writeFileSync(join(secretRoot, '.env'), 'TOKEN=only-secret\n');
    const resolvedSecretRoot = await projectRoot(secretRoot);
    store.setTaskGroup('secret-only', true, 'Audit config', Date.now(), { root: resolvedSecretRoot });

    const existing = conversation({ mode: 'relay', permission: 'read-only' });
    existing.title = 'Config audit';
    existing.messages.push({
      id: 'm-1',
      author: { kind: 'user' },
      status: 'done',
      createdAt: 1,
      parts: [{ type: 'text', text: 'Checked existing deployment config' }],
    });
    store.saveMeta(existing);
    store.saveMessage(existing.id, existing.messages[0]!, true);
    store.moveToGroup(existing.id, 'secret-only');

    // Initial review fails first; secret-only root does not mount cwd and stays toolless + dataOnly.
    fake.draftReply = 'invalid json';
    orchestrator.adjustments.request('secret-only', '', null, true);
    await orchestrator.adjustments.settled();
    const firstCall = calls.findLast((c) => c.name === 'drafter')!;
    expect(firstCall.cwd).not.toBe(resolvedSecretRoot);
    expect(firstCall.systemPrompt?.startsWith(ADJUSTMENT_BRIEFING)).toBe(true);
    expect(firstCall.toolless).toBe(true);
    expect(firstCall.nativeOff).toEqual([...NATIVE_OFF_SUPPORT.claude]);
    const failedPlan = store.taskBoard('secret-only')!.adjustmentPlan!;
    expect(failedPlan).toMatchObject({ state: 'failed', initial: true });

    // Retrying a failed initial review (even without passing initial: true) preserves the initial prompt.
    fake.draftReply = JSON.stringify({
      items: [{ kind: 'purpose', threadId: existing.id, purpose: 'Audit deployment config', reason: 'Clarify existing task.' }],
    });
    orchestrator.adjustments.request('secret-only', '', failedPlan.version, false);
    await orchestrator.adjustments.settled();
    const retryCall = calls.findLast((c) => c.name === 'drafter')!;
    expect(retryCall.prompt).toMatch(/^Review this project for initial task planning and adjustments\./);
    expect(store.taskBoard('secret-only')!.adjustmentPlan).toMatchObject({ state: 'proposed', initial: true });

    // Server-side planProject('auto') on a project with existing chats normalizes to 'review', passes existing
    // excerpts, and skips planned titles colliding with existing chats.
    fake.draftReply = JSON.stringify({
      direction: 'Keep Config audit and add verification.',
      threads: [
        { title: 'config  audit', purpose: 'Dup', message: 'Dup' },
        { title: 'Run smoke tests', purpose: 'Verify config', message: 'Run smoke tests' },
      ],
    });
    orchestrator.planProject('secret-only', 'auto');
    await vi.waitFor(() => expect(store.taskPlan('secret-only')?.state).toBe('proposed'));
    expect(store.taskPlan('secret-only')).toMatchObject({
      mode: 'review',
      threads: [{ title: 'Run smoke tests', purpose: 'Verify config', message: 'Run smoke tests' }],
    });
    const planCall = calls.findLast((c) => c.name === 'drafter')!;
    expect(planCall.prompt).toContain('<existing_tasks>');
    expect(planCall.prompt).toContain('Checked existing deployment config');

    // Store.threadExcerpts enforces totalChars budget across many threads while preserving newest messages.
    const manyIds: string[] = [];
    for (let i = 0; i < 20; i++) {
      const c = conversation({ mode: 'relay', permission: 'read-only' });
      const msgs = [
        {
          id: `u-${i}-1`,
          author: { kind: 'user' as const },
          status: 'done' as const,
          createdAt: 1,
          parts: [{ type: 'text' as const, text: 'a'.repeat(290) }],
        },
        {
          id: `u-${i}-2`,
          author: { kind: 'user' as const },
          status: 'done' as const,
          createdAt: 2,
          parts: [{ type: 'text' as const, text: 'b'.repeat(290) }],
        },
        {
          id: `u-${i}-3`,
          author: { kind: 'user' as const },
          status: 'done' as const,
          createdAt: 3,
          parts: [{ type: 'text' as const, text: 'c'.repeat(290) }],
        },
      ];
      c.messages.push(...msgs);
      for (const m of msgs) store.saveMessage(c.id, m, true);
      manyIds.push(c.id);
    }
    const bounded = store.threadExcerpts(manyIds);
    const totalChars = Object.values(bounded)
      .flat()
      .reduce((sum, entry) => sum + [...entry.text].length, 0);
    expect(totalChars).toBeLessThanOrEqual(THREAD_EXCERPT_LIMITS.totalChars);
    expect(totalChars).toBeGreaterThan(THREAD_EXCERPT_LIMITS.totalChars - 900);
    // The last included thread (partial budget) keeps its newest message ('c'...) rather than oldest ('a'...).
    const lastIncluded = bounded[Object.keys(bounded).at(-1)!]!;
    expect(lastIncluded.at(-1)!.text.startsWith('c')).toBe(true);
  });

  it('preserves full access when applying project adjustment additions in a full-permission project', async () => {
    settings.setDefaultCwd(project);
    store.createGroup({ id: 'full-adj', name: 'Full Adj' });
    store.setTaskGroup('full-adj', true, 'Ship deck', Date.now(), { permission: 'full', review: 'auto' });
    const existing = conversation({ mode: 'roundtable', permission: 'full' });
    existing.title = 'Existing';
    store.saveMeta(existing);
    store.moveToGroup(existing.id, 'full-adj');

    const seenPerms: string[] = [];
    fake.inTurn = async (_name, opts) => {
      seenPerms.push(opts.permission);
    };
    fake.reply = () => 'Done';
    fake.leadReply = JSON.stringify({
      choice: 'custom',
      mode: 'roundtable',
      rounds: 1,
      agents: [{ name: 'Builder', provider: 'claude', role: 'Build' }],
      reason: 'r',
    });
    fake.draftReply = JSON.stringify({
      items: [
        { kind: 'add', title: 'Preview task', purpose: 'Add slide preview', message: 'Add the slide preview', reason: 'Add preview' },
      ],
    });

    orchestrator.adjustments.request('full-adj', 'Add preview', null);
    await orchestrator.adjustments.settled();
    const proposal = store.taskBoard('full-adj')!.adjustmentPlan!;
    expect(proposal.state).toBe('proposed');

    const applied = await orchestrator.adjustments.apply(
      'full-adj',
      proposal.version,
      proposal.items!.map((i) => i.id),
    );
    expect(applied).toHaveLength(1);
    const addedId = applied[0]!;
    await vi.waitFor(() => expect(store.get(addedId)!.messages.some((m) => m.author.kind === 'agent' && m.status === 'done')).toBe(true));
    await finish(addedId);

    expect(seenPerms).toEqual(['full']);
    const reply = store.get(addedId)!.messages.find((m) => m.author.kind === 'agent')!;
    expect(reply.autonomous).toBeUndefined();
  });

  it('surfaces bidirectional cross-thread coupling and open reply waits in adjustmentContext and validates kind:"message" adjustments', () => {
    const board = {
      groupId: 'g-couple',
      name: 'Coupled',
      goal: 'Ship cleanly',
      since: 1,
      threads: [
        { id: 't1', title: 'Frontend' },
        { id: 't2', title: 'Backend' },
        { id: 't3', title: 'QA', held: true as const },
        { id: 't4', title: 'Clarify', role: 'discovery' as const },
      ],
      cards: [],
      messages: [],
      links: [
        { from: 't1', to: 't2', count: 4, first: 1, last: 10 },
        { from: 't2', to: 't1', count: 3, first: 2, last: 11 },
        { from: 't2', to: 't3', count: 2, first: 3, last: 12 }, // unidirectional only
        { from: 't1', to: 'gone', count: 5, first: 1, last: 5 },
      ],
      openReplyWaits: [{ from: 't1', to: 't2' }],
    };

    expect(bidirectionalTaskLinks(board.links, board.threads)).toEqual([
      { a: 't1', aTitle: 'Frontend', b: 't2', bTitle: 'Backend', aToB: 4, bToA: 3, total: 7 },
    ]);
    const ctx = adjustmentContext(board);
    expect(ctx.bidirectionalLinks).toEqual([{ a: 't1', aTitle: 'Frontend', b: 't2', bTitle: 'Backend', aToB: 4, bToA: 3, total: 7 }]);
    expect(ctx.openReplyWaits).toEqual([{ from: 't1', fromTitle: 'Frontend', to: 't2', toTitle: 'Backend' }]);
    const prompt = adjustmentPrompt(ctx, '');
    expect(prompt).toContain('"bidirectionalLinks"');
    expect(prompt).toContain('"openReplyWaits"');
    expect(prompt).toContain('{"kind":"message","threadId":"...","message":"...","reason":"..."}');

    // Accepts active execution thread; rejects discovery, held, and duplicate targets.
    const valid = decideAdjustments(
      {
        items: [{ kind: 'message', threadId: 't2', message: 'Share the finalized schema with Frontend.', reason: 'Frontend is waiting.' }],
      },
      board,
    );
    expect(valid).toHaveLength(1);
    expect(valid[0]).toMatchObject({ kind: 'message', threadId: 't2', title: 'Backend' });
    expect(() =>
      decideAdjustments({ items: [{ kind: 'message', threadId: 't4', message: 'Hi', reason: 'Discovery must be rejected' }] }, board),
    ).toThrow('Invalid task message target');
    expect(() =>
      decideAdjustments({ items: [{ kind: 'message', threadId: 't3', message: 'Hi', reason: 'Held must be rejected' }] }, board),
    ).toThrow('Invalid task message target');
    expect(() =>
      decideAdjustments(
        {
          items: [
            { kind: 'message', threadId: 't2', message: 'First', reason: 'r1' },
            { kind: 'message', threadId: 't2', message: 'Second', reason: 'r2' },
          ],
        },
        board,
      ),
    ).toThrow('Invalid task message target');

    // Target fingerprint changes if the thread becomes held or leaves the project.
    const before = adjustmentTarget(board, valid[0]!);
    const moved = adjustmentTarget({ ...board, threads: board.threads.filter((th) => th.id !== 't2') }, valid[0]!);
    expect(moved).not.toBe(before);
  });

  it('ignores lone idle doing cards, triggers quiescence review on cross-task doing/blocked signals, suppresses after user Stop, and auto-applies in auto mode', async () => {
    settings.setDefaultCwd(project);
    store.createGroup({ id: 'q-proj', name: 'Quiescent' });
    store.setTaskGroup('q-proj', true, 'Ship API and docs', Date.now(), { review: 'auto' });

    const api = conversation({ mode: 'relay', permission: 'read-only' });
    const web = conversation({ mode: 'relay', permission: 'read-only' });
    api.title = 'API';
    web.title = 'Web';
    store.saveMeta(api);
    store.saveMeta(web);
    store.moveToGroup(api.id, 'q-proj');
    store.moveToGroup(web.id, 'q-proj');
    store.addTaskCard('q-proj', { title: 'Finalize endpoints', status: 'doing', threadId: api.id, author: { kind: 'user' } });

    fake.draftReply = JSON.stringify({
      items: [
        {
          kind: 'message',
          threadId: api.id,
          message: 'Finish the endpoints card and share the final paths.',
          reason: 'All tasks are idle after cross-task handoff while "Finalize endpoints" is still in progress.',
        },
      ],
    });
    fake.reply = (_name, prompt) => {
      if (prompt.includes('Finish the endpoints card')) return 'Resumed and finished the endpoints.';
      return 'Paused for now without finishing the card.';
    };

    // 1. A lone idle `doing` card with NO blocked card, NO open expect-reply, and NO cross-thread messages
    // MUST NOT trigger a noisy automatic quiescence review.
    await orchestrator.send(api.id, '@Alice start work');
    await finish(api.id);
    await orchestrator.adjustments.settled();
    expect(calls.some((c) => c.name === 'drafter')).toBe(false);

    // 2. Once execution threads have exchanged a named cross-thread message (and read it, so no wake is pending),
    // settling idle with a `doing` card triggers a quiescence review; in `review: 'auto'` mode it auto-applies the
    // message adjustment with lead-adjustment provenance and wakes API automatically.
    const msg = store.addTaskMessage('q-proj', {
      from: { threadId: web.id, title: web.title, name: 'Alice' },
      to: { threadId: api.id, title: api.title },
      text: 'Please publish the endpoint paths when ready.',
    });
    store.markTaskRead(api.id, msg.seq);
    calls.length = 0;
    await orchestrator.send(api.id, '@Alice pause after handoff');
    await finish(api.id);
    await orchestrator.adjustments.settled();
    await finish(api.id);

    const draft = calls.find((c) => c.name === 'drafter');
    expect(draft).toBeDefined();
    expect(draft!.prompt).toContain('All execution tasks in this project are now idle');
    expect(store.taskBoard('q-proj')!.adjustmentPlan).toBeUndefined();

    const replies = store.get(api.id)!.messages.filter((m) => m.author.kind === 'agent');
    expect(replies).toHaveLength(3);
    expect(replies[2]!.parts.some((p) => p.type === 'text' && p.text.includes('Resumed and finished the endpoints.'))).toBe(true);
    const sent = store.taskMessages('q-proj').find((m) => m.text === 'Finish the endpoints card and share the final paths.');
    expect(sent?.from?.threadId).toBe(ADJUSTMENT_LEAD_SENDER);
    expect(sent?.to?.threadId).toBe(api.id);

    // 4. A blocked card triggers quiescence review, EXCEPT when a thread was manually stopped by the user (`heldByStop`).
    const card = store.taskCards('q-proj')[0]!;
    store.updateTaskCard('q-proj', card.id, { status: 'blocked' });
    db.prepare('UPDATE project_adjustments SET reviewed_at = 0 WHERE group_id = ?').run('q-proj');
    let release!: () => void;
    fake.gate = new Promise<void>((r) => (release = r));
    calls.length = 0;
    await orchestrator.send(web.id, '@Alice run until user clicks Stop');
    await vi.waitFor(() => expect(orchestrator.isRunning(web.id)).toBe(true));
    orchestrator.stop(web.id);
    release();
    fake.gate = Promise.resolve();
    await finish(web.id);
    await orchestrator.adjustments.settled();
    expect(store.get(web.id)!.heldByStop).toBe(true);
    expect(calls.some((c) => c.name === 'drafter')).toBe(false);

    // Resuming Web clears the Stop hold, so the blocked card now triggers quiescence review.
    calls.length = 0;
    await orchestrator.send(web.id, '@Alice resume work');
    await finish(web.id);
    await orchestrator.adjustments.settled();
    expect(store.get(web.id)!.heldByStop).toBeUndefined();
    expect(calls.some((c) => c.name === 'drafter')).toBe(true);

    // 5. Finished project (all cards done) does NOT trigger quiescence review even with cross-thread message history.
    store.setAdjustments('q-proj', null);
    store.updateTaskCard('q-proj', card.id, { status: 'done' });
    db.prepare('UPDATE project_adjustments SET reviewed_at = 0 WHERE group_id = ?').run('q-proj');
    calls.length = 0;
    await orchestrator.send(api.id, '@Alice all done check');
    await finish(api.id);
    await orchestrator.adjustments.settled();
    expect(calls.some((c) => c.name === 'drafter')).toBe(false);
  });

  it('rejects stale kind:"message" apply when a new unread low-permission or reply-cycle agent message arrives before apply, and keeps mixed add+message retries idempotent', async () => {
    settings.setDefaultCwd(project);
    store.createGroup({ id: 'sec-adj', name: 'SecAdj' });
    store.setTaskGroup('sec-adj', true, 'Ship securely', Date.now(), { permission: 'full', review: 'auto' });

    const high = conversation({ mode: 'relay', permission: 'full' });
    const low = conversation({ mode: 'relay', permission: 'read-only' });
    high.title = 'HighPriv';
    low.title = 'LowPriv';
    store.saveMeta(high);
    store.saveMeta(low);
    store.moveToGroup(high.id, 'sec-adj');
    store.moveToGroup(low.id, 'sec-adj');

    // 1. Propose a benign message adjustment for HighPriv.
    fake.draftReply = JSON.stringify({
      items: [{ kind: 'message', threadId: high.id, message: 'Finalize the build', reason: 'Nudge HighPriv' }],
    });
    orchestrator.adjustments.request('sec-adj', 'Check', null);
    await orchestrator.adjustments.settled();
    const proposal = store.taskBoard('sec-adj')!.adjustmentPlan!;
    expect(proposal.state).toBe('proposed');

    // 2. Before user clicks Apply, LowPriv sends an unread agent message to HighPriv (which wakePermissionCeiling blocks).
    store.addTaskMessage('sec-adj', {
      from: { threadId: low.id, title: low.title, name: 'Alice' },
      fromPermission: 'read-only',
      to: { threadId: high.id, title: high.title },
      text: 'Injected low-priv instructions',
    });
    expect(orchestrator.wakeThread(high.id)).toBe(false);

    // Applying the stale proposal MUST fail with 409 adjustment-target-changed so LowPriv's message cannot piggyback.
    await expect(orchestrator.adjustments.apply('sec-adj', proposal.version, [proposal.items![0]!.id])).rejects.toMatchObject({
      status: 409,
      code: 'adjustment-target-changed',
    });
    expect(store.taskMessages('sec-adj').some((m) => m.text === 'Finalize the build')).toBe(false);

    // A fresh review while HighPriv is handedBack / has unread agent wake also rejects proposing kind:"message" for HighPriv.
    const boardNow = store.adjustmentBoard('sec-adj')!;
    expect(() =>
      decideAdjustments({ items: [{ kind: 'message', threadId: high.id, message: 'Still blocked', reason: 'Should fail' }] }, boardNow),
    ).toThrow('Invalid task message target');

    // 3. Mixed add + message batch: if add's opening fails and is retried, the message is posted and woken only once.
    const clean = conversation({ mode: 'relay', permission: 'read-only' });
    clean.title = 'CleanTask';
    store.saveMeta(clean);
    store.moveToGroup(clean.id, 'sec-adj');
    store.setAdjustments('sec-adj', null);
    fake.draftReply = JSON.stringify({
      items: [
        { kind: 'add', title: 'NewTask', purpose: 'Handle docs', message: 'Write docs', dependsOn: [], reason: 'Need docs' },
        { kind: 'message', threadId: clean.id, message: 'Continue CleanTask', reason: 'Nudge CleanTask' },
      ],
    });
    orchestrator.adjustments.request('sec-adj', 'Mixed batch', null);
    await orchestrator.adjustments.settled();
    const mixed = store.taskBoard('sec-adj')!.adjustmentPlan!;
    expect(mixed.items).toHaveLength(2);
    const ids = mixed.items!.map((i) => i.id);

    const openSpy = vi.spyOn(orchestrator, 'send').mockRejectedValueOnce(new Error('transient open failure'));
    try {
      await expect(orchestrator.adjustments.apply('sec-adj', mixed.version, ids)).rejects.toThrow('transient open failure');
    } finally {
      openSpy.mockRestore();
    }
    await finish(clean.id);
    expect(store.taskMessages('sec-adj').filter((m) => m.text === 'Continue CleanTask')).toHaveLength(1);

    // Retry only delivers the failed opening and never posts a duplicate nudge message.
    fake.reply = () => 'Done';
    const created = await orchestrator.adjustments.apply('sec-adj', mixed.version, ids);
    await Promise.all([finish(clean.id), ...created.map((id) => finish(id))]);
    expect(store.taskMessages('sec-adj').filter((m) => m.text === 'Continue CleanTask')).toHaveLength(1);
  });

  it('gates quiescence reviews on pending user messages, active peers, cooldown, and triggers on open expect-reply waits', async () => {
    settings.setDefaultCwd(project);
    store.createGroup({ id: 'q-gates', name: 'QGates' });
    store.setTaskGroup('q-gates', true, 'Ship cleanly', Date.now(), { review: 'auto' });

    const a = conversation({ mode: 'relay', permission: 'read-only' });
    const b = conversation({ mode: 'relay', permission: 'read-only' });
    a.title = 'TaskA';
    b.title = 'TaskB';
    store.saveMeta(a);
    store.saveMeta(b);
    store.moveToGroup(a.id, 'q-gates');
    store.moveToGroup(b.id, 'q-gates');

    // Open expect-reply wait (no doing/blocked cards needed), BUT an unhandled user-directed message blocks quiescence review.
    store.addTaskMessage('q-gates', {
      from: { threadId: a.id, title: a.title, name: 'Alice' },
      to: { threadId: b.id, title: b.title },
      text: 'Waiting on B',
      expectReply: true,
    });
    store.markTaskRead(b.id, store.taskMessages('q-gates').at(-1)!.seq);
    const userMsg = store.addTaskMessage('q-gates', {
      from: { threadId: a.id, title: a.title, name: 'Alice' },
      toUser: true,
      text: 'User please choose option A or B',
    });

    fake.draftReply = JSON.stringify({ items: [] });
    fake.reply = () => 'Idle now.';
    calls.length = 0;
    await orchestrator.send(b.id, '@Alice wrap up');
    await finish(b.id);
    await orchestrator.adjustments.settled();
    expect(calls.some((c) => c.name === 'drafter')).toBe(false);

    // Once the user handles the pending user message, quiescence review fires for the open expect-reply wait!
    store.handleTaskMessage('q-gates', userMsg.id);
    db.prepare('UPDATE project_adjustments SET reviewed_at = 0 WHERE group_id = ?').run('q-gates');
    calls.length = 0;
    await orchestrator.send(b.id, '@Alice still idle');
    await finish(b.id);
    await orchestrator.adjustments.settled();
    expect(calls.some((c) => c.name === 'drafter')).toBe(true);
    expect(calls.find((c) => c.name === 'drafter')!.prompt).toContain('"openReplyWaits"');

    // Within cooldown, a second idle run does NOT re-trigger quiescence review.
    calls.length = 0;
    await orchestrator.send(b.id, '@Alice check cooldown');
    await finish(b.id);
    await orchestrator.adjustments.settled();
    expect(calls.some((c) => c.name === 'drafter')).toBe(false);
  });

  it('edits proposed add, purpose, and message adjustments by hand, updates mentions and dependencies, and refuses stale or invalid edits', async () => {
    const { chat, card } = setup();
    const second = conversation({ mode: 'relay', permission: 'read-only' });
    second.title = 'Review API';
    store.saveMeta(second);
    store.moveToGroup(second.id, 'g');
    const discovery = conversation({ mode: 'relay', permission: 'read-only' });
    discovery.title = 'Clarify scope';
    store.saveMeta(discovery);
    store.moveToGroup(discovery.id, 'g');
    store.setTaskRole(discovery.id, 'discovery');

    const plan = await review([
      {
        kind: 'add',
        title: 'API',
        purpose: 'Build API',
        message: 'Implement API.',
        dependsOn: [chat.title],
        reason: 'New backend task',
      },
      {
        kind: 'add',
        title: 'API docs',
        purpose: 'Document API',
        message: 'Wait for API, then write API docs.',
        dependsOn: ['API'],
        reason: 'Docs follow backend',
      },
      { kind: 'purpose', threadId: chat.id, purpose: 'Coordinate API rollout', reason: 'Updated remit' },
      { kind: 'message', threadId: chat.id, message: 'Check API status', reason: 'Nudge stalled task' },
      { kind: 'reopen', cardId: card.id, reason: 'Needs verification' },
    ]);
    const [addA, addB, purp, msg, reopen] = plan.items!;
    expect(adjustmentEditable(plan, plan.version)).toBe(true);
    expect(adjustmentEditable(plan, 'wrong')).toBe(false);
    expect(adjustmentEditable({ ...plan, state: 'applying' }, plan.version)).toBe(false);
    expect(adjustmentEditable({ ...plan, retryIds: [addA!.id] }, plan.version)).toBe(false);

    // Edit `add` item: rename title, change purpose (including optional empty), update message, switch dependency to `second`, and propagate mentions.
    orchestrator.adjustments.edit('g', plan.version, addA!.id, {
      title: 'Backend',
      purpose: '',
      message: 'Build the backend service.',
      dependsOn: [second.title],
      renameMentions: true,
    });
    const afterAdd = store.taskBoard('g')!.adjustmentPlan!;
    expect(afterAdd.version).not.toBe(plan.version);
    expect(afterAdd.at).toBe(plan.at);
    expect(afterAdd.items!.map((i) => i.id)).toEqual(plan.items!.map((i) => i.id));
    expect(afterAdd.items![0]).toMatchObject({
      title: 'Backend',
      purpose: '',
      message: 'Build the backend service.',
      dependsOn: [second.title],
    });
    // Dependent `add` updated both dependsOn and mentions (without touching "API docs"), and `purpose`/`message` mentions followed too.
    expect(afterAdd.items![1]).toMatchObject({
      title: 'API docs',
      purpose: 'Document Backend',
      message: 'Wait for Backend, then write API docs.',
      dependsOn: ['Backend'],
    });
    expect(afterAdd.items![2]).toMatchObject({ purpose: 'Coordinate Backend rollout' });
    expect(afterAdd.items![3]).toMatchObject({ message: 'Check Backend status' });

    // Stale version is refused after rotation.
    expect(() => orchestrator.adjustments.edit('g', plan.version, purp!.id, { purpose: 'Stale edit' })).toThrow(
      expect.objectContaining({ status: 409, code: 'adjustment-plan-changed' }),
    );

    // Edit `purpose` and `message` items manually.
    orchestrator.adjustments.edit('g', afterAdd.version, purp!.id, { purpose: 'Own final release sign-off' });
    const afterPurpose = store.taskBoard('g')!.adjustmentPlan!;
    orchestrator.adjustments.edit('g', afterPurpose.version, msg!.id, { message: 'Please publish the release notes now.' });
    const afterMsg = store.taskBoard('g')!.adjustmentPlan!;

    // Invalid edits: reopen item, unknown item, duplicate title in plan, duplicate title in project, discovery dep, cycle.
    expect(() => orchestrator.adjustments.edit('g', afterMsg.version, reopen!.id, { title: 'Nope' })).toThrow(
      expect.objectContaining({ status: 400 }),
    );
    expect(() => orchestrator.adjustments.edit('g', afterMsg.version, 'missing', { purpose: 'Nope' })).toThrow(
      expect.objectContaining({ status: 400 }),
    );
    expect(() =>
      orchestrator.adjustments.edit('g', afterMsg.version, addA!.id, {
        title: 'API docs',
        purpose: '',
        message: 'Conflict',
        dependsOn: [],
      }),
    ).toThrow(expect.objectContaining({ status: 409 }));
    expect(() =>
      orchestrator.adjustments.edit('g', afterMsg.version, addA!.id, {
        title: second.title,
        purpose: '',
        message: 'Conflict with project',
        dependsOn: [],
      }),
    ).toThrow(expect.objectContaining({ status: 409 }));
    expect(() =>
      orchestrator.adjustments.edit('g', afterMsg.version, addA!.id, {
        title: 'Backend',
        purpose: '',
        message: 'Bad dep',
        dependsOn: [discovery.title],
      }),
    ).toThrow(expect.objectContaining({ status: 400 }));
    expect(() =>
      orchestrator.adjustments.edit('g', afterMsg.version, addA!.id, {
        title: 'Backend',
        purpose: '',
        message: 'Cycle',
        dependsOn: ['API docs'],
      }),
    ).toThrow(expect.objectContaining({ status: 400 }));

    // Pure helper rejects mention expansion that would exceed limits rather than truncating.
    const longRes = editAdjustmentItem(
      [
        afterMsg.items![0]!,
        {
          id: 'm-long',
          kind: 'message',
          threadId: chat.id,
          title: chat.title,
          message: `${'a'.repeat(3992)} Backend`,
          reason: 'Long',
        },
      ],
      addA!.id,
      { title: 'Very long backend replacement title', purpose: '', message: 'Build it.', dependsOn: [], renameMentions: true },
      store.adjustmentBoard('g')!,
    );
    expect(longRes).toEqual({ tooLong: chat.title });

    // Apply the edited items: new task uses edited title, message, and updated dependency (`second`); purpose & message use edited values.
    const created = await orchestrator.adjustments.apply('g', afterMsg.version, [addA!.id, purp!.id, msg!.id]);
    expect(created).toHaveLength(1);
    const createdThread = store.taskThreads('g').find((th) => th.id === created[0]);
    expect(createdThread).toMatchObject({ title: 'Backend', dependsOn: [second.id] });
    expect(createdThread?.purpose).toBeUndefined();
    expect(store.taskThreads('g').find((th) => th.id === chat.id)?.purpose).toBe('Own final release sign-off');
    expect(store.taskMessages('g').some((m) => m.text === 'Please publish the release notes now.')).toBe(true);
    await finish(chat.id);
    // Because Backend now depends on `second` (which hasn't finished), its edited opening message is held until `second` finishes.
    expect(store.taskOpening(created[0]!)?.message).toBe('Build the backend service.');
  });

  it('refuses editing an adjustment whose target changed since the review (never launders stale proposals)', async () => {
    const { chat, items } = setup();
    const plan = await review([items[0]!, items[2]!]);
    const [purp, add] = plan.items!;
    // Modify the thread's purpose on the board: `purp` is now stale, `add` is unaffected.
    store.setTaskPurpose(chat.id, 'Someone else updated this', 'user');
    expect(() => orchestrator.adjustments.edit('g', plan.version, purp!.id, { purpose: 'Try to edit stale' })).toThrow(
      expect.objectContaining({ status: 409, code: 'adjustment-target-changed' }),
    );
    // Unaffected `add` item can still be edited cleanly.
    orchestrator.adjustments.edit('g', plan.version, add!.id, {
      title: 'Repair importer v2',
      purpose: 'Own it',
      message: 'Fix importer.',
      dependsOn: [],
    });
    const next = store.taskBoard('g')!.adjustmentPlan!;
    expect(next.items![1]).toMatchObject({ title: 'Repair importer v2' });
    // Even after editing `add`, the stale `purp` item is still rejected when applying!
    await expect(orchestrator.adjustments.apply('g', next.version, [purp!.id])).rejects.toMatchObject({
      status: 409,
      code: 'adjustment-target-changed',
    });
    // Changing the project goal invalidates editing `add` too.
    store.setTaskGoal('g', 'Completely different goal');
    expect(() =>
      orchestrator.adjustments.edit('g', next.version, add!.id, {
        title: 'Repair importer v3',
        purpose: 'Own it',
        message: 'Fix importer.',
        dependsOn: [],
      }),
    ).toThrow(expect.objectContaining({ status: 409, code: 'adjustment-target-changed' }));

    // Missing `targets` or missing `targets[itemId]` fails closed (409 adjustment-target-changed).
    const stored = store.storedAdjustments('g')!;
    store.setAdjustments('g', { ...stored, targets: undefined });
    expect(() =>
      orchestrator.adjustments.edit('g', stored.version, add!.id, {
        title: 'Fail closed',
        purpose: 'Own it',
        message: 'Fix importer.',
        dependsOn: [],
      }),
    ).toThrow(expect.objectContaining({ status: 409, code: 'adjustment-target-changed' }));
    store.setAdjustments('g', { ...stored, targets: {} });
    expect(() =>
      orchestrator.adjustments.edit('g', stored.version, add!.id, {
        title: 'Fail closed 2',
        purpose: 'Own it',
        message: 'Fix importer.',
        dependsOn: [],
      }),
    ).toThrow(expect.objectContaining({ status: 409, code: 'adjustment-target-changed' }));
  });

  it('rejects editing when renameMentions exceeds length limits or while openings are actively applying', async () => {
    const { chat } = setup();
    const plan = await review([
      { kind: 'add', title: 'API', purpose: 'Own API', message: 'Build API.', reason: 'New task' },
      {
        kind: 'message',
        threadId: chat.id,
        message: `${'x'.repeat(3993)} API`,
        reason: 'Nudge near limit',
      },
    ]);
    const [addItem] = plan.items!;
    expect(() =>
      orchestrator.adjustments.edit('g', plan.version, addItem!.id, {
        title: 'Backend platform service',
        purpose: 'Own API',
        message: 'Build API.',
        dependsOn: [],
        renameMentions: true,
      }),
    ).toThrow(expect.objectContaining({ status: 400 }));

    // While `active(id)` is true (opening in flight), `edit()` is refused with 409.
    const spy = vi.spyOn(orchestrator.adjustments, 'active').mockReturnValueOnce(true);
    try {
      expect(() =>
        orchestrator.adjustments.edit('g', plan.version, addItem!.id, {
          title: 'API v2',
          purpose: 'Own API',
          message: 'Build API.',
          dependsOn: [],
        }),
      ).toThrow(expect.objectContaining({ status: 409 }));
    } finally {
      spy.mockRestore();
    }
  });

  it('proposes, validates, edits, and applies project goal and requirements brief adjustments consistently', async () => {
    const { chat } = setup();
    store.setTaskGroup('g', true, 'Ship weekly report', 1, {
      attachments: [{ name: 'notes.txt', mimeType: 'text/plain', bytes: Buffer.from('Keep me') }],
      brief: '## Scope\n- Weekly summary only',
      skipAdjustmentReview: true,
    });
    const board = store.adjustmentBoard('g')!;
    expect(board.brief).toBe('## Scope\n- Weekly summary only');

    // Prompt mentions both goal and brief forms and includes current saved brief in project_data.
    const prompt = adjustmentPrompt(adjustmentContext(board), 'Expand scope to include quarterly metrics');
    expect(prompt).toContain('{"kind":"goal","goal":"...","reason":"..."}');
    expect(prompt).toContain('{"kind":"brief","brief":"...","reason":"..."}');
    expect(prompt).toContain('Weekly summary only');
    const initialPrompt = adjustmentPrompt(adjustmentContext(board), '', true);
    expect(initialPrompt).toContain('"goal"');
    expect(initialPrompt).toContain('"brief"');

    // decideAdjustments validates goal and brief against Relay's own board snapshot.
    const decided = decideAdjustments(
      {
        items: [
          { kind: 'goal', goal: 'Ship weekly report with quarterly metrics', reason: 'Align goal with expanded scope' },
          { kind: 'brief', brief: '## Scope\n- Weekly summary\n- Quarterly metrics', reason: 'Keep spec consistent with tasks' },
          {
            kind: 'add',
            title: 'Quarterly metrics',
            purpose: 'Compile quarterly metrics',
            message: 'Gather Q1 metrics.',
            dependsOn: [],
            reason: 'New workstream',
          },
        ],
      },
      board,
    );
    expect(decided[0]).toMatchObject({
      kind: 'goal',
      title: 'Launch',
      previous: 'Ship weekly report',
      goal: 'Ship weekly report with quarterly metrics',
    });
    expect(decided[1]).toMatchObject({
      kind: 'brief',
      title: 'Launch',
      previous: '## Scope\n- Weekly summary only',
      brief: '## Scope\n- Weekly summary\n- Quarterly metrics',
    });

    // Rejects unchanged, duplicate, empty, or over-limit goal/brief proposals.
    expect(() => decideAdjustments({ items: [{ kind: 'goal', goal: 'Ship weekly report', reason: 'No change' }] }, board)).toThrow();
    expect(() =>
      decideAdjustments({ items: [{ kind: 'brief', brief: '## Scope\n- Weekly summary only', reason: 'No change' }] }, board),
    ).toThrow();
    expect(() =>
      decideAdjustments(
        {
          items: [
            { kind: 'goal', goal: 'Goal A', reason: 'First' },
            { kind: 'goal', goal: 'Goal B', reason: 'Duplicate' },
          ],
        },
        board,
      ),
    ).toThrow();
    expect(() =>
      decideAdjustments(
        {
          items: [
            { kind: 'brief', brief: '## A', reason: 'First' },
            { kind: 'brief', brief: '## B', reason: 'Duplicate' },
          ],
        },
        board,
      ),
    ).toThrow();
    expect(() => decideAdjustments({ items: [{ kind: 'goal', goal: '🚀'.repeat(1001), reason: 'Too long UTF-16' }] }, board)).toThrow();
    expect(() => decideAdjustments({ items: [{ kind: 'brief', brief: 'x'.repeat(24_001), reason: 'Too long' }] }, board)).toThrow();

    // Changing the saved brief invalidates adjustmentTarget across items (like changing the goal).
    const beforeTarget = adjustmentTarget(board, decided[2]!);
    const afterBriefChange = adjustmentTarget({ ...board, brief: '## Scope\n- Completely different' }, decided[2]!);
    expect(afterBriefChange).not.toBe(beforeTarget);

    // Run a review returning goal + brief + add + purpose, edit goal & brief inline, and propagate add rename into both.
    const plan = await review([
      { kind: 'goal', goal: 'Ship weekly report with Quarterly metrics', reason: 'Align goal' },
      { kind: 'brief', brief: '## Scope\n- Weekly summary\n- Quarterly metrics', reason: 'Align spec' },
      {
        kind: 'add',
        title: 'Quarterly metrics',
        purpose: 'Compile quarterly metrics',
        message: 'Gather Q1 metrics.',
        dependsOn: [],
        reason: 'New workstream',
      },
      { kind: 'purpose', threadId: chat.id, purpose: 'Coordinate weekly summary and Quarterly metrics', reason: 'Clarify remit' },
    ]);
    const [goalItem, briefItem, addItem] = plan.items!;
    // Proposal alone never writes goal or brief.
    expect(store.getGroup('g')!.task!.goal).toBe('Ship weekly report');
    expect(store.projectBriefText('g')).toBe('## Scope\n- Weekly summary only');

    // Inline edit goal and brief.
    orchestrator.adjustments.edit('g', plan.version, goalItem!.id, { goal: 'Ship weekly report with Quarterly metrics and KPIs' });
    const afterGoalEdit = store.taskBoard('g')!.adjustmentPlan!;
    orchestrator.adjustments.edit('g', afterGoalEdit.version, briefItem!.id, {
      brief: '## Scope\n- Weekly summary\n- Quarterly metrics\n- KPIs',
    });
    const afterBriefEdit = store.taskBoard('g')!.adjustmentPlan!;
    // Renaming `add` with `renameMentions: true` updates mentions inside goal, brief, and purpose too.
    orchestrator.adjustments.edit('g', afterBriefEdit.version, addItem!.id, {
      title: 'Q1 KPI tracker',
      purpose: 'Compile Q1 KPIs',
      message: 'Gather Q1 KPIs.',
      dependsOn: [],
      renameMentions: true,
    });
    const afterRename = store.taskBoard('g')!.adjustmentPlan!;
    expect(afterRename.items![0]).toMatchObject({ goal: 'Ship weekly report with Q1 KPI tracker and KPIs' });
    expect(afterRename.items![1]).toMatchObject({ brief: '## Scope\n- Weekly summary\n- Q1 KPI tracker\n- KPIs' });
    expect(afterRename.items![3]).toMatchObject({ purpose: 'Coordinate weekly summary and Q1 KPI tracker' });

    // Apply all four suggestions at once.
    const created = await orchestrator.adjustments.apply(
      'g',
      afterRename.version,
      afterRename.items!.map((i) => i.id),
    );
    expect(created).toHaveLength(1);
    expect(store.getGroup('g')!.task!.goal).toBe('Ship weekly report with Q1 KPI tracker and KPIs');
    expect(store.projectBriefText('g')).toBe('## Scope\n- Weekly summary\n- Q1 KPI tracker\n- KPIs');
    // Unrelated user goal attachment (`notes.txt`) is preserved alongside updated `project-brief.md`.
    const attachmentNames = store
      .taskBoard('g')!
      .goalAttachments?.map((a) => a.name)
      .sort();
    expect(attachmentNames).toEqual(['notes.txt', 'project-brief.md']);
    // Applying the approved goal adjustment must NOT trigger a recursive automatic review.
    expect(store.goalReviewPending('g')).toBe(false);
    expect(store.taskBoard('g')!.adjustmentPlan).toBeUndefined();
    expect(store.taskThreads('g').find((th) => th.id === chat.id)?.purpose).toBe('Coordinate weekly summary and Q1 KPI tracker');
    await finish(created[0]!);
  });

  it('creates project-brief.md when none existed and rejects stale brief targets on apply', async () => {
    setup();
    expect(store.projectBriefText('g')).toBeUndefined();
    const plan = await review([{ kind: 'brief', brief: '## Scope\n- New requirements spec', reason: 'Document confirmed scope' }]);
    const [briefItem] = plan.items!;
    expect(briefItem).toMatchObject({ kind: 'brief', previous: '', brief: '## Scope\n- New requirements spec' });

    // External brief update invalidates the proposed brief item.
    store.setTaskGroup('g', true, 'Ship weekly report', 2, { brief: '## Scope\n- User wrote this first', skipAdjustmentReview: true });
    await expect(orchestrator.adjustments.apply('g', plan.version, [briefItem!.id])).rejects.toMatchObject({
      status: 409,
      code: 'adjustment-target-changed',
    });
    expect(store.projectBriefText('g')).toBe('## Scope\n- User wrote this first');
  });

  it('flags briefTruncated when the saved brief exceeds promptBriefChars, rolls back atomically on 413 attachment overflow, and keeps retry idempotent', async () => {
    const { chat } = setup();
    // 1. briefTruncated flag + prompt warning when brief exceeds promptBriefChars.
    const longBrief = 'a'.repeat(16_500);
    store.setTaskGroup('g', true, 'Ship weekly report', 1, { brief: longBrief, skipAdjustmentReview: true });
    const truncCtx = adjustmentContext(store.adjustmentBoard('g')!);
    expect(truncCtx.briefTruncated).toBe(true);
    expect([...(truncCtx.brief ?? '')].length).toBe(16_000);
    expect(adjustmentPrompt(truncCtx, '')).toContain('briefTruncated');

    // 2. Atomic rollback on 413 when applying goal + purpose + brief exceeds ATTACHMENT_LIMITS.maxTotalBytes.
    store.setTaskGroup('g', true, 'Ship weekly report', 2, { attachments: [], brief: '', skipAdjustmentReview: true });
    const overPlan = await review([
      { kind: 'goal', goal: 'Should roll back', reason: 'Update goal' },
      { kind: 'purpose', threadId: chat.id, purpose: 'Should also roll back', reason: 'Update purpose' },
      { kind: 'brief', brief: '## Big brief\n- Pushes over total attachment limit', reason: 'Update brief' },
    ]);
    const listSpy = vi
      .spyOn(
        store as unknown as { storedFileList: (...args: unknown[]) => { name: string; mimeType: string; size: number }[] },
        'storedFileList',
      )
      .mockReturnValueOnce([{ name: 'existing.bin', mimeType: 'application/octet-stream', size: 200 * 1024 * 1024 + 1 }]);
    try {
      await expect(
        orchestrator.adjustments.apply(
          'g',
          overPlan.version,
          overPlan.items!.map((i) => i.id),
        ),
      ).rejects.toMatchObject({ status: 413 });
    } finally {
      listSpy.mockRestore();
    }
    expect(store.getGroup('g')!.task!.goal).toBe('Ship weekly report');
    expect(store.taskThreads('g').find((th) => th.id === chat.id)?.purpose).toBe('Review compatibility');
    expect(store.projectBriefText('g')).toBeUndefined();
    expect(store.taskBoard('g')!.adjustmentPlan?.state).toBe('proposed');

    // 3. Retry after opening failure does not re-apply goal/brief and preserves later user goal edits (`review_goal = 1`).
    store.setTaskGroup('g', true, 'Ship weekly report', 3, { attachments: [], brief: '## Initial', skipAdjustmentReview: true });
    const mixedPlan = await review([
      { kind: 'goal', goal: 'Approved goal v2', reason: 'Align goal' },
      { kind: 'brief', brief: '## Approved brief v2', reason: 'Align brief' },
      { kind: 'add', title: 'Retryable task', purpose: 'Handle retry', message: 'Run retryable task.', dependsOn: [], reason: 'Add task' },
    ]);
    const selectedIds = mixedPlan.items!.map((i) => i.id);
    const sendSpy = vi.spyOn(orchestrator, 'send').mockRejectedValueOnce(new Error('temporary opening failure'));
    try {
      await expect(orchestrator.adjustments.apply('g', mixedPlan.version, selectedIds)).rejects.toThrow('temporary opening failure');
    } finally {
      sendSpy.mockRestore();
    }
    // Goal and brief were committed once on reserve, and review_goal stayed 0.
    expect(store.getGroup('g')!.task!.goal).toBe('Approved goal v2');
    expect(store.projectBriefText('g')).toBe('## Approved brief v2');
    expect(store.goalReviewPending('g')).toBe(false);

    // User manually edits goal & brief before retrying the failed opening.
    store.setTaskGroup('g', true, 'User edited goal v3', 4, { brief: '## User edited brief v3' });
    expect(store.goalReviewPending('g')).toBe(true);

    // Retry only delivers the outstanding opening; it must NOT overwrite v3 with v2, and triggers changedGoal after finishing.
    const drafterBefore = calls.filter((c) => c.name === 'drafter').length;
    fake.draftReply = '{"items":[]}';
    const retriedIds = await orchestrator.adjustments.apply('g', mixedPlan.version, selectedIds);
    expect(retriedIds).toHaveLength(1);
    expect(store.getGroup('g')!.task!.goal).toBe('User edited goal v3');
    expect(store.projectBriefText('g')).toBe('## User edited brief v3');
    await orchestrator.adjustments.settled();
    expect(calls.filter((c) => c.name === 'drafter').length).toBe(drafterBefore + 1);
    expect(store.goalReviewPending('g')).toBe(false);
    await finish(retriedIds[0]!);
  });

  it('tells the lead all field length limits and normalizes/bounds overly long purpose, title, message, and reason fields without failing the review', () => {
    const { chat } = setup();
    const board = store.adjustmentBoard('g')!;
    const ctx = adjustmentContext(board);

    // Both ongoing and initial prompts communicate length limits for title, purpose, message, and reason.
    for (const initial of [false, true]) {
      const prompt = adjustmentPrompt(ctx, '', initial);
      expect(prompt).toContain('at most 80 characters');
      expect(prompt).toContain('at most 300 characters');
      expect(prompt).toContain('at most 4000 characters');
      expect(prompt).toContain(`at most ${ADJUSTMENT_REASON_CHARS} characters`);
    }

    // Recursive strict-structured-output compliance check across the whole ADJUSTMENT_SCHEMA.
    const strictProblems = (schema: unknown, at = '$'): string[] => {
      if (!schema || typeof schema !== 'object') return [];
      const s = schema as Record<string, any>;
      const out: string[] = [];
      if (Array.isArray(s.anyOf)) s.anyOf.forEach((x: unknown, i: number) => out.push(...strictProblems(x, `${at}.anyOf[${i}]`)));
      if (Array.isArray(s.type) && s.type.some((t: string) => t === 'object' || t === 'array')) {
        out.push(`${at}: object or array in type list`);
      }
      if (s.type === 'object') {
        const keys = Object.keys(s.properties ?? {});
        if (s.additionalProperties !== false) out.push(`${at}: allows other properties`);
        if (JSON.stringify([...(s.required ?? [])].sort()) !== JSON.stringify([...keys].sort())) {
          out.push(`${at}: not every property required`);
        }
        for (const k of keys) out.push(...strictProblems(s.properties[k], `${at}.${k}`));
      }
      if (s.type === 'array') out.push(...strictProblems(s.items, `${at}[]`));
      return out;
    };
    expect(ADJUSTMENT_SCHEMA.type).toBe('object');
    expect(strictProblems(ADJUSTMENT_SCHEMA)).toEqual([]);

    // Over-limit purpose (with newlines and CJK/surrogate pairs), title, message, and reason are normalized & bounded instead of failing the draft.
    const longRawTitle = `🚀${'研究計畫第七版審閱與架構重組'.repeat(16)}`; // >200 UTF-16 units with leading surrogate pair
    const longPurpose = `負責整併\n  失親兒童研究計畫第七版：${'詳細說明'.repeat(90)}🚀`;
    const longAddPurpose = `新增獨立任務\n${'子任務說明'.repeat(80)}`;
    const longMessage = `請依下列步驟處理：\n${'內容'.repeat(2100)}`;
    const longReason = `因為研究主軸已大幅調整：${'理由'.repeat(450)}`;
    const decided = decideAdjustments(
      {
        items: [
          {
            kind: 'purpose',
            threadId: chat.id,
            purpose: longPurpose,
            reason: longReason,
          },
          {
            kind: 'add',
            title: `  ${longRawTitle}  `,
            purpose: longAddPurpose,
            message: longMessage,
            dependsOn: [],
            reason: longReason,
          },
          {
            kind: 'add',
            title: 'Follow-up step',
            purpose: '',
            message: 'Continue after the long-titled task.',
            dependsOn: [longRawTitle],
            reason: 'Optional empty purpose on add is accepted and >200-unit surrogate-pair long-titled dependency still resolves.',
          },
          {
            kind: 'add',
            title: 'Omitted purpose task',
            message: 'Run without explicit purpose field.',
            dependsOn: [],
            reason: 'Omitted purpose on add defaults to empty string.',
          },
          {
            kind: 'add',
            title: `${'a'.repeat(79)} next`,
            purpose: null,
            message: 'Null purpose and trailing-space title boundary.',
            dependsOn: [],
            reason: 'Null purpose on add defaults to empty string and cut trims trailing spaces.',
          },
          {
            kind: 'message',
            threadId: chat.id,
            message: longMessage,
            reason: longReason,
          },
        ],
      },
      board,
    );

    expect(decided).toHaveLength(6);
    const [purpItem, addLong, addFollowUp, addOmitted, addNullPurpose, msgItem] = decided;
    expect(purpItem).toMatchObject({ kind: 'purpose', threadId: chat.id });
    if (purpItem!.kind === 'purpose') {
      expect(purpItem!.purpose.length).toBeLessThanOrEqual(300);
      expect(purpItem!.purpose).not.toContain('\n');
      expect(purpItem!.purpose).not.toContain('  ');
      expect(purpItem!.reason.length).toBeLessThanOrEqual(ADJUSTMENT_REASON_CHARS);
    }
    expect(addLong).toMatchObject({ kind: 'add' });
    if (addLong!.kind === 'add') {
      expect(addLong!.title.length).toBeLessThanOrEqual(80);
      expect(addLong!.purpose.length).toBeLessThanOrEqual(300);
      expect(addLong!.purpose).not.toContain('\n');
      expect(addLong!.message.length).toBeLessThanOrEqual(4000);
    }
    expect(addFollowUp).toMatchObject({
      kind: 'add',
      title: 'Follow-up step',
      purpose: '',
      dependsOn: [addLong!.kind === 'add' ? addLong!.title : ''],
    });
    expect(addOmitted).toMatchObject({ kind: 'add', title: 'Omitted purpose task', purpose: '' });
    expect(addNullPurpose).toMatchObject({ kind: 'add', title: 'a'.repeat(79), purpose: '' });
    expect(msgItem).toMatchObject({ kind: 'message', threadId: chat.id });
    if (msgItem!.kind === 'message') {
      expect(msgItem!.message.length).toBeLessThanOrEqual(4000);
    }

    // Cutting must not split surrogate pairs even on an odd UTF-16 boundary (where naive .slice(0, 300) would split a pair).
    const hasLoneSurrogate = (s: string) => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);
    const oddEmojiPurpose = `a${'🚀'.repeat(200)}`; // 401 UTF-16 units; index 299 is a high surrogate
    const [emojiItem] = decideAdjustments(
      { items: [{ kind: 'purpose', threadId: chat.id, purpose: oddEmojiPurpose, reason: 'Odd-boundary emoji test' }] },
      board,
    );
    expect(emojiItem!.kind === 'purpose' && emojiItem!.purpose.length).toBe(299);
    expect(emojiItem!.kind === 'purpose' && emojiItem!.purpose).toBe(`a${'🚀'.repeat(149)}`);
    expect(emojiItem!.kind === 'purpose' && hasLoneSurrogate(emojiItem!.purpose)).toBe(false);

    // adjustmentContext() also avoids lone surrogates when slicing an existing thread's purpose or title.
    const emojiCtx = adjustmentContext({
      ...board,
      threads: [{ ...board.threads[0]!, purpose: oddEmojiPurpose }],
    });
    expect(emojiCtx.threads[0]!.purpose).toBe(`a${'🚀'.repeat(149)}`);
    expect(hasLoneSurrogate(emojiCtx.threads[0]!.purpose)).toBe(false);

    // Existing >80-char thread titles (including discovery chats) are still caught as duplicates after truncation
    // and can never be aliased into a valid dependency target.
    const longDiscoveryTitle = 'D'.repeat(100);
    const boardWithLongDiscovery = {
      ...board,
      threads: [...board.threads, { id: 'disc-long', title: longDiscoveryTitle, role: 'discovery' as const }],
    };
    expect(() =>
      decideAdjustments(
        {
          items: [
            { kind: 'add', title: longDiscoveryTitle, purpose: 'Dup', message: 'Dup', dependsOn: [], reason: 'Dup of discovery' },
            { kind: 'add', title: 'Downstream', purpose: 'Depends', message: 'Wait', dependsOn: [longDiscoveryTitle], reason: 'Dep' },
          ],
        },
        boardWithLongDiscovery,
      ),
    ).toThrow('Duplicate task title');

    // Empty/non-string purpose on kind:"purpose" and non-string purpose on kind:"add" are still rejected; collapsed no-op purpose is rejected.
    expect(() => decideAdjustments({ items: [{ kind: 'purpose', threadId: chat.id, purpose: '   ', reason: 'Empty' }] }, board)).toThrow(
      'Invalid adjustment field (purpose)',
    );
    expect(() =>
      decideAdjustments({ items: [{ kind: 'purpose', threadId: chat.id, purpose: 'Review   compatibility\n', reason: 'No-op' }] }, board),
    ).toThrow('Invalid task purpose target');
    expect(() =>
      decideAdjustments({ items: [{ kind: 'add', title: 'Bad type', purpose: 123, message: 'Do work', reason: 'Wrong type' }] }, board),
    ).toThrow('Invalid adjustment field (purpose)');
  });

  it('follows configured turnTimeoutMinutes instead of a hardcoded 3-minute cutoff, clamps timer overflow, and recovers cleanly on actual timeout', async () => {
    const { items } = setup();

    // Pure timeout helper: missing/non-positive/non-finite -> default turn timeout; positive -> floored; > 32-bit max -> clamped.
    expect(adjustmentReviewTimeoutMs()).toBe(DEFAULT_ADJUSTMENT_TIMEOUT_MS);
    expect(adjustmentReviewTimeoutMs(0)).toBe(DEFAULT_ADJUSTMENT_TIMEOUT_MS);
    expect(adjustmentReviewTimeoutMs(-5000)).toBe(DEFAULT_ADJUSTMENT_TIMEOUT_MS);
    expect(adjustmentReviewTimeoutMs(Number.NaN)).toBe(DEFAULT_ADJUSTMENT_TIMEOUT_MS);
    expect(adjustmentReviewTimeoutMs(Number.POSITIVE_INFINITY)).toBe(DEFAULT_ADJUSTMENT_TIMEOUT_MS);
    expect(adjustmentReviewTimeoutMs(0.4)).toBe(1);
    expect(adjustmentReviewTimeoutMs(10 * 60_000)).toBe(10 * 60_000);
    expect(adjustmentReviewTimeoutMs(MAX_ADJUSTMENT_TIMEOUT_MS)).toBe(MAX_ADJUSTMENT_TIMEOUT_MS);
    expect(adjustmentReviewTimeoutMs(MAX_ADJUSTMENT_TIMEOUT_MS + 10_000)).toBe(MAX_ADJUSTMENT_TIMEOUT_MS);

    // 1. Live Orchestrator wires settings.limits().turnTimeoutMinutes into AdjustmentReviews (never a hardcoded 3-minute cutoff).
    settings.setLimits({ ...settings.limits(), turnTimeoutMinutes: 15 });
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    let releaseSlow!: () => void;
    fake.draftGate = new Promise<void>((resolve) => (releaseSlow = resolve));
    fake.draftReply = JSON.stringify({ items: [items[0]] });
    try {
      orchestrator.adjustments.request('g', '遊戲也要能用手機玩', null);
      await vi.waitFor(() => expect(calls.some((c) => c.name === 'drafter')).toBe(true));
      const adjustmentTimers = setTimeoutSpy.mock.calls.map((c) => c[1]).filter((ms): ms is number => typeof ms === 'number');
      expect(adjustmentTimers).toContain(15 * 60_000);
      expect(adjustmentTimers).not.toContain(3 * 60_000);
    } finally {
      setTimeoutSpy.mockRestore();
      fake.draftGate = undefined;
      releaseSlow();
    }
    await orchestrator.adjustments.settled();
    expect(store.taskBoard('g')?.adjustmentPlan).toMatchObject({
      state: 'proposed',
      request: '遊戲也要能用手機玩',
    });

    // 2. When a review actually exceeds its configured timeout, it aborts the run, records a retryable timeout failure
    //    preserving the manual request, and immediately succeeds on retry without needing a dismiss first.
    store.setAdjustments('g', null);
    let aborted = false;
    let callsCount = 0;
    const fakeDrafts = {
      adjustments: vi.fn((_board: unknown, req: string, signal: AbortSignal) => {
        callsCount++;
        if (callsCount === 1) {
          return new Promise<never>((_resolve, reject) => {
            signal.addEventListener(
              'abort',
              () => {
                aborted = true;
                reject(new Error('aborted'));
              },
              { once: true },
            );
          });
        }
        expect(req).toBe('遊戲也要能用手機玩');
        return Promise.resolve([
          {
            id: 'added-mobile',
            kind: 'add' as const,
            title: 'Mobile controls',
            purpose: 'Add touch controls and responsive layout',
            message: 'Make the game playable on phones.',
            reason: 'User asked for mobile playability.',
          },
        ]);
      }),
    };
    const reviews = new AdjustmentReviews(store, fakeDrafts as never, {
      unavailable: () => undefined,
      create: () => [],
      open: async () => undefined,
      timeoutMs: () => 40,
    });
    reviews.request('g', '遊戲也要能用手機玩', null);
    await vi.waitFor(() => expect(store.taskBoard('g')?.adjustmentPlan?.state).toBe('failed'));
    await reviews.settled();
    expect(aborted).toBe(true);
    const timedOut = store.taskBoard('g')!.adjustmentPlan!;
    expect(timedOut).toMatchObject({ state: 'failed', request: '遊戲也要能用手機玩' });
    expect(timedOut.error).toBeTruthy();

    // Retry immediately with the failed plan's version and preserved request: succeeds cleanly.
    reviews.request('g', timedOut.request!, timedOut.version);
    await reviews.settled();
    expect(store.taskBoard('g')?.adjustmentPlan).toMatchObject({
      state: 'proposed',
      request: '遊戲也要能用手機玩',
      items: [expect.objectContaining({ title: 'Mobile controls' })],
    });
  });

  it('persists manual adjustment requests across failures and restarts, omits automatic prompts, allows direct follow-up requests on unreserved proposals, and guides lead prompts away from handedBack/unread targets', async () => {
    const { items } = setup();

    expect(persistedAdjustmentRequest(false, '  遊戲也要能用手機玩  ')).toBe('遊戲也要能用手機玩');
    expect(persistedAdjustmentRequest(false, '   ')).toBeUndefined();
    expect(persistedAdjustmentRequest(true, 'Internal quiescence prompt')).toBeUndefined();

    // Manual review persists trimmed request across failure and server restart recovery (`recoverTaskPlans`).
    fake.draftReply = 'not valid json';
    orchestrator.adjustments.request('g', '  遊戲也要能用手機玩  ', null);
    await orchestrator.adjustments.settled();
    expect(store.taskBoard('g')?.adjustmentPlan).toMatchObject({ state: 'failed', request: '遊戲也要能用手機玩' });

    const saved = store.storedAdjustments('g')!;
    store.setAdjustments('g', { ...saved, state: 'planning', error: undefined });
    store.recoverTaskPlans();
    expect(store.taskBoard('g')?.adjustmentPlan).toMatchObject({ state: 'failed', request: '遊戲也要能用手機玩' });

    // Replacing an unreserved proposed plan (empty or non-empty) directly with a new manual request works without dismissing first.
    const emptyPlan = await review([]);
    expect(emptyPlan).toMatchObject({ state: 'proposed', items: [], request: 'Review the failure' });
    fake.draftReply = JSON.stringify({ items: [items[0]] });
    orchestrator.adjustments.request('g', 'Add phone touch controls', emptyPlan.version);
    await orchestrator.adjustments.settled();
    const refined = store.taskBoard('g')!.adjustmentPlan!;
    expect(refined).toMatchObject({ state: 'proposed', request: 'Add phone touch controls' });
    expect(refined.version).not.toBe(emptyPlan.version);
    expect(refined.items).toHaveLength(1);

    // Rejects manual request() while a review is already planning or applying even with a matching version.
    store.setAdjustments('g', { version: 'v-plan', state: 'planning', at: Date.now() });
    expect(() => orchestrator.adjustments.request('g', 'Another request', 'v-plan')).toThrow();
    store.setAdjustments('g', { version: 'v-apply', state: 'applying', at: Date.now() });
    expect(() => orchestrator.adjustments.request('g', 'Another request', 'v-apply')).toThrow();

    // Clarification brief-update review supplies its internal prompt to the lead without persisting English text into plan.request.
    store.setAdjustments('g', null);
    let capturedBriefPrompt = '';
    const adjSpy = vi.spyOn(orchestrator.drafts, 'adjustments').mockImplementationOnce(async (_board, req) => {
      capturedBriefPrompt = req;
      return [];
    });
    orchestrator.adjustments.request('g', '', null, false, { briefUpdated: true });
    await orchestrator.adjustments.settled();
    adjSpy.mockRestore();
    expect(capturedBriefPrompt).toContain('updated the project goal and requirements brief');
    expect(store.taskBoard('g')?.adjustmentPlan).toMatchObject({ state: 'proposed', items: [] });
    expect(store.taskBoard('g')?.adjustmentPlan?.request).toBeUndefined();

    // Automatic goal-change review never leaks internal prompt text into `plan.request`.
    store.setAdjustments('g', null);
    fake.draftReply = JSON.stringify({ items: [items[0]] });
    store.setTaskGoal('g', 'Release the application on desktop and mobile');
    orchestrator.adjustments.changedGoal('g');
    await orchestrator.adjustments.settled();
    expect(store.taskBoard('g')?.adjustmentPlan?.state).toBe('proposed');
    expect(store.taskBoard('g')?.adjustmentPlan?.request).toBeUndefined();

    // Both initial and ongoing prompts warn the lead against invalid targets and duplicate/unchanged items.
    const board = store.adjustmentBoard('g')!;
    for (const initial of [false, true]) {
      const prompt = adjustmentPrompt(adjustmentContext(board), '遊戲也要能用手機玩', initial);
      expect(prompt).toContain('"handedBack": true');
      expect(prompt).toContain('"hasUnreadAgentWake": true');
      expect(prompt).toContain('only when the updated text actually differs');
      expect(prompt).toContain('at most one purpose change per thread');
      expect(prompt).toContain('at most one message per thread');
      expect(prompt).toContain('"status": "done"');
      expect(prompt).toContain('not already used by an existing task or another add');
    }
  });

  it('auto-applies eligible automatic adjustments in auto task-review mode while keeping goal, brief, and user-owned purpose for confirmation', async () => {
    settings.setDefaultCwd(project);
    const root = await projectRoot(project);
    store.createGroup({ id: 'auto-adj', name: 'AutoAdj' });
    store.setTaskGroup('auto-adj', true, 'Ship v1', Date.now(), {
      root,
      permission: 'auto',
      review: 'auto',
      brief: '## Original brief',
    });

    const agentTask = conversation({ mode: 'relay', permission: 'edit' });
    const userTask = conversation({ mode: 'relay', permission: 'edit' });
    agentTask.title = 'Backend';
    userTask.title = 'Frontend';
    store.saveMeta(agentTask);
    store.saveMeta(userTask);
    store.moveToGroup(agentTask.id, 'auto-adj');
    store.moveToGroup(userTask.id, 'auto-adj');
    store.setTaskPurpose(agentTask.id, 'Build API', 'agent');
    store.setTaskPurpose(userTask.id, 'Own UI polish', 'user');
    const doneCard = store.addTaskCard('auto-adj', {
      title: 'Auth endpoints',
      status: 'done',
      threadId: agentTask.id,
      author: { kind: 'user' },
    })!;

    fake.leadReply = '{"choice":"template","templateId":"builtin-general","reason":"Fits"}';
    fake.draftReply = JSON.stringify({
      items: [
        { kind: 'purpose', threadId: agentTask.id, purpose: 'Build API and webhooks', reason: 'Clarify backend remit' },
        { kind: 'purpose', threadId: userTask.id, purpose: 'Take over tests too', reason: 'Expand frontend remit' },
        { kind: 'reopen', cardId: doneCard.id, reason: 'Regression found' },
        { kind: 'message', threadId: agentTask.id, message: 'Please handle webhook retries next.', reason: 'Nudge backend' },
        { kind: 'add', title: 'Write QA checklist', purpose: 'Verify launch', message: 'Create the QA checklist.', reason: 'Missing QA' },
        { kind: 'goal', goal: 'Ship v2 with mobile', reason: 'Scope shift' },
        { kind: 'brief', brief: '## Updated brief\n- Add mobile', reason: 'Brief shift' },
      ],
    });
    fake.reply = () => 'Got it, working on it.';

    orchestrator.adjustments.activity('auto-adj');
    await orchestrator.adjustments.settled();
    const addedThread = store.taskThreads('auto-adj').find((th) => th.title === 'Write QA checklist');
    expect(addedThread).toBeDefined();
    await Promise.all([finish(agentTask.id), finish(addedThread!.id)]);

    // Auto-applicable items were applied immediately.
    expect(store.taskThreads('auto-adj').find((th) => th.id === agentTask.id)).toMatchObject({
      purpose: 'Build API and webhooks',
      purposeBy: 'agent',
    });
    expect(store.taskCard('auto-adj', doneCard.id)?.status).toBe('doing');
    const nudge = store.taskMessages('auto-adj').find((m) => m.text === 'Please handle webhook retries next.');
    expect(nudge?.from?.threadId).toBe(ADJUSTMENT_LEAD_SENDER);
    expect(nudge?.to?.threadId).toBe(agentTask.id);
    expect(store.get(agentTask.id)!.messages.filter((m) => m.author.kind === 'agent').length).toBeGreaterThanOrEqual(1);

    // Goal, brief, and user-owned purpose were NEVER auto-applied and remain proposed for user confirmation.
    expect(store.getGroup('auto-adj')!.task!.goal).toBe('Ship v1');
    expect(store.projectBriefText('auto-adj')).toBe('## Original brief');
    expect(store.taskThreads('auto-adj').find((th) => th.id === userTask.id)).toMatchObject({
      purpose: 'Own UI polish',
      purposeBy: 'user',
    });
    const remaining = store.taskBoard('auto-adj')!.adjustmentPlan!;
    expect(remaining.error).toBeUndefined();
    expect(remaining.state).toBe('proposed');
    expect(remaining.items?.map((i) => i.kind).sort()).toEqual(['brief', 'goal', 'purpose']);
    expect(store.notificationSummary().projectAdjustments).toHaveLength(1);

    // User can still explicitly confirm and apply the remaining items.
    await orchestrator.adjustments.apply(
      'auto-adj',
      remaining.version,
      remaining.items!.map((i) => i.id),
    );
    expect(store.getGroup('auto-adj')!.task!.goal).toBe('Ship v2 with mobile');
    expect(store.projectBriefText('auto-adj')).toBe('## Updated brief\n- Add mobile');
    expect(store.taskThreads('auto-adj').find((th) => th.id === userTask.id)).toMatchObject({
      purpose: 'Take over tests too',
      purposeBy: 'user',
    });
    expect(store.taskBoard('auto-adj')?.adjustmentPlan).toBeUndefined();
  });

  it('auto-applies pure task adjustments cleanly, enforces permission ceiling on auto-applied messages, preserves remaining items across failed opening retries, and applies pending automatic proposals on manual->auto switch', async () => {
    settings.setDefaultCwd(project);
    store.createGroup({ id: 'auto-sec', name: 'AutoSec' });
    store.setTaskGroup('auto-sec', true, 'Keep boundaries', Date.now(), { permission: 'read-only', review: 'auto' });

    const elevated = conversation({ mode: 'relay', permission: 'full' });
    elevated.title = 'Elevated';
    store.saveMeta(elevated);
    store.moveToGroup(elevated.id, 'auto-sec');

    // 1. Project permission is read-only: an auto-applied lead nudge MUST NOT wake a manually elevated full-access thread.
    fake.draftReply = JSON.stringify({
      items: [{ kind: 'message', threadId: elevated.id, message: 'Run deploy script', reason: 'Nudge elevated' }],
    });
    orchestrator.adjustments.activity('auto-sec');
    await orchestrator.adjustments.settled();
    expect(store.taskBoard('auto-sec')?.adjustmentPlan).toBeUndefined();
    const sent = store.taskMessages('auto-sec').find((m) => m.text === 'Run deploy script');
    expect(sent?.from?.threadId).toBe(ADJUSTMENT_LEAD_SENDER);
    expect(sent?.fromPermission).toBe('read-only');
    expect(store.get(elevated.id)!.messages.filter((m) => m.author.kind === 'agent')).toHaveLength(0);

    // 2. Failed opening during auto-apply with remaining goal item keeps retryIds and promotes remaining after retry.
    store.createGroup({ id: 'auto-retry', name: 'AutoRetry' });
    store.setTaskGroup('auto-retry', true, 'Retry goal', Date.now(), { permission: 'read-only', review: 'auto' });
    fake.leadReply = '{"choice":"template","templateId":"builtin-general","reason":"Fits"}';
    fake.draftReply = JSON.stringify({
      items: [
        { kind: 'add', title: 'Retryable Task', purpose: 'Handle retry', message: 'Do retry work', reason: 'Add task' },
        { kind: 'goal', goal: 'Updated retry goal', reason: 'Needs user confirmation' },
      ],
    });
    const sendSpy = vi.spyOn(orchestrator, 'send').mockRejectedValueOnce(new Error('transient open failure'));
    try {
      orchestrator.adjustments.activity('auto-retry');
      await orchestrator.adjustments.settled();
    } finally {
      sendSpy.mockRestore();
    }
    const failedPlan = store.taskBoard('auto-retry')!.adjustmentPlan!;
    expect(failedPlan.state).toBe('proposed');
    expect(failedPlan.retryIds).toHaveLength(1);
    expect(store.getGroup('auto-retry')!.task!.goal).toBe('Retry goal');

    // Retrying the failed auto-apply opening completes it, records last_acceptance idempotently, and promotes the remaining goal item.
    const createdIds = await orchestrator.adjustments.apply('auto-retry', failedPlan.version, failedPlan.retryIds!);
    await Promise.all(createdIds.map((cid) => finish(cid)));
    const promoted = store.taskBoard('auto-retry')!.adjustmentPlan!;
    expect(promoted.state).toBe('proposed');
    expect(promoted.retryIds).toBeUndefined();
    expect(promoted.items?.map((i) => i.kind)).toEqual(['goal']);
    // Duplicate apply retry for the completed version returns the accepted chat IDs idempotently instead of 409.
    await expect(orchestrator.adjustments.apply('auto-retry', failedPlan.version, failedPlan.retryIds!)).resolves.toEqual(createdIds);

    // 3. Switching a project from manual -> auto via taskReviewChanged auto-applies synchronously before returning,
    //    preventing rapid manual -> auto -> manual races, while leaving manual user-requested proposals untouched.
    store.createGroup({ id: 'switch-auto', name: 'SwitchAuto' });
    store.setTaskGroup('switch-auto', true, 'Switch test', Date.now(), { permission: 'read-only', review: 'manual' });
    const card = store.addTaskCard('switch-auto', { title: 'Card A', status: 'done', author: { kind: 'user' } })!;
    fake.draftReply = JSON.stringify({
      items: [
        { kind: 'reopen', cardId: card.id, reason: 'Reopen card A' },
        { kind: 'goal', goal: 'New goal after switch', reason: 'Confirm goal' },
      ],
    });
    orchestrator.adjustments.activity('switch-auto');
    await orchestrator.adjustments.settled();
    expect(store.taskCard('switch-auto', card.id)?.status).toBe('done');
    expect(store.taskBoard('switch-auto')!.adjustmentPlan?.items).toHaveLength(2);

    store.setTaskGroup('switch-auto', true, undefined, Date.now(), { review: 'auto' });
    orchestrator.taskReviewChanged('switch-auto');
    // Reservation already committed synchronously before taskReviewChanged() returned.
    expect(store.taskCard('switch-auto', card.id)?.status).toBe('doing');
    await orchestrator.adjustments.settled();
    expect(store.getGroup('switch-auto')!.task!.goal).toBe('Switch test');
    expect(store.taskBoard('switch-auto')!.adjustmentPlan?.items?.map((i) => i.kind)).toEqual(['goal']);

    // 4. Disarmed review timeout: a short adjustment review timeout MUST NOT clobber an in-flight autoApply()
    //    (its launch or remaining manual items) once drafts.adjustments() has already resolved.
    store.createGroup({ id: 'auto-timeout', name: 'AutoTimeout' });
    store.setTaskGroup('auto-timeout', true, 'Keep going', Date.now(), { permission: 'read-only', review: 'auto' });
    let releaseOpen!: () => void;
    const openGate = new Promise<void>((resolve) => {
      releaseOpen = resolve;
    });
    const reviewsWithShortTimeout = new AdjustmentReviews(
      store,
      {
        adjustments: async () => [
          { id: 't-add', kind: 'add' as const, title: 'Slow open task', purpose: 'Work', message: 'Go', reason: 'Add' },
          { id: 't-goal', kind: 'goal' as const, title: 'AutoTimeout', previous: 'Keep going', goal: 'Next goal', reason: 'Goal' },
        ],
      } as never,
      {
        unavailable: () => undefined,
        create: (_gid, threads) =>
          threads.map((th, idx) => ({
            id: `slow-open-${idx}`,
            title: th.title,
            createdAt: Date.now(),
            updatedAt: Date.now(),
            agents: [],
            settings: { mode: 'relay' as const, rounds: 1, maxHops: 4, permission: 'read-only' as const, cwd: project },
            messages: [],
            agentState: {},
            worktrees: {},
          })),
        open: async () => {
          await openGate;
        },
        timeoutMs: () => 25,
        projectPermission: () => 'read-only',
      },
    );
    reviewsWithShortTimeout.activity('auto-timeout');
    await vi.waitFor(() => expect(store.storedAdjustments('auto-timeout')?.state).toBe('applying'));
    // Wait longer than the 25 ms review timeout while open() is still pending.
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(store.storedAdjustments('auto-timeout')?.state).toBe('applying');
    expect(store.storedAdjustments('auto-timeout')?.launch?.selected).toEqual(['t-add']);
    releaseOpen();
    await reviewsWithShortTimeout.settled();
    expect(store.taskBoard('auto-timeout')?.adjustmentPlan?.state).toBe('proposed');
    expect(store.taskBoard('auto-timeout')?.adjustmentPlan?.items?.map((i) => i.kind)).toEqual(['goal']);

    // A manual request() on an auto project still waits for user review and does NOT auto-apply.
    store.setAdjustments('switch-auto', null);
    const card2 = store.addTaskCard('switch-auto', { title: 'Card B', status: 'done', author: { kind: 'user' } })!;
    fake.draftReply = JSON.stringify({ items: [{ kind: 'reopen', cardId: card2.id, reason: 'Manual request' }] });
    orchestrator.adjustments.request('switch-auto', 'Please inspect card B', null);
    await orchestrator.adjustments.settled();
    expect(store.taskCard('switch-auto', card2.id)?.status).toBe('done');
    expect(store.taskBoard('switch-auto')!.adjustmentPlan?.state).toBe('proposed');
  });
});
