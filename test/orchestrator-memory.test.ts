/*
 * Long-term memory in team runs: a reply's blocks taken out and recorded, what teammates and later
 * conversations are given (the briefing's pinned notes, notes recalled once per session), the reply's
 * card following the note, memory switched off, and the lead agent tidying after a run.
 *
 * The fake CLI, and what each test starts with, are in ./orchestrator-harness.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CONFIG } from '../src/server/config';
import { collectTurnRecalledNotes, mergeRecalledMemoryNotes } from '../src/shared/memory';
import { MEMORY_LIMITS, type MemoryNote, type MessagePart } from '../src/shared/types';
import { segments, shownSegments } from '../src/web/chat';
import { segmentLayer } from '../src/web/focus';
import { agentMessages, calls, conversation, fake, finish, orchestrator, settings, store, textOf } from './orchestrator-harness';

const note = (over: Partial<MemoryNote> & { id: string; text: string }): MemoryNote => ({
  basis: 'user',
  state: 'active',
  author: { kind: 'user' },
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

describe('long-term memory in team runs', () => {
  // On by default, but off in the tests (`RELAY_LONG_TERM_MEMORY=off`, test/setup.ts): these tests are about it
  // on (the harness's own beforeEach, which makes `orchestrator`, runs first).
  beforeEach(() => orchestrator.memory.updateSettings({ enabled: true }));

  it("takes a reply's blocks out of its text, records them, and tells the next teammate", async () => {
    const conv = conversation({ mode: 'roundtable', permission: 'read-only' });
    fake.reply = (name) =>
      name === 'Alice' ? 'Noted.\n\n<remember scope="project" basis="user">The user deploys with scripts/deploy.sh.</remember>' : undefined;
    await orchestrator.send(conv.id, 'Remember: we deploy with scripts/deploy.sh');
    await finish(conv.id);

    const [alice] = agentMessages(store.get(conv.id)!);
    expect(textOf(alice!)).toBe('Noted.');
    const part = alice!.parts.find((p) => p.type === 'memory');
    expect(part).toMatchObject({
      notes: [{ op: 'saved', status: 'active', text: 'The user deploys with scripts/deploy.sh.', cwd: conv.settings.cwd }],
    });
    const [saved] = orchestrator.memory.view().notes;
    expect(saved).toMatchObject({
      text: 'The user deploys with scripts/deploy.sh.',
      cwd: conv.settings.cwd,
      basis: 'user',
      author: { kind: 'agent', name: 'Alice', provider: 'claude' },
      conversationId: conv.id,
      messageId: alice!.id,
    });
    // Bob reads what Alice saved, with its id, so he can correct it.
    const bob = calls.find((c) => c.name === 'Bob')!;
    expect(bob.prompt).toContain(`<memory_saved>\n- saved [${saved!.id}]: The user deploys with scripts/deploy.sh.\n</memory_saved>`);
    // Every member is told what memory is for.
    expect(bob.systemPrompt).toContain('# Long-term memory');
    expect(bob.systemPrompt).toContain(`working directory (${conv.settings.cwd})`);
  });

  it('counts a reply that only saved a note as one that said something', async () => {
    const conv = conversation({ mode: 'relay' });
    fake.reply = () => '<remember>Short answers, please.</remember>';
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    const [reply] = agentMessages(store.get(conv.id)!);
    expect(reply!.passed).toBe(false);
    expect(textOf(reply!)).toBe('');
  });

  it('gives a later conversation the pinned notes in its briefing, and matching notes once per session', async () => {
    const first = conversation({ mode: 'relay' });
    store.saveMemoryNote(note({ id: 'm_pin', text: 'Answer in Traditional Chinese.', pinned: 'user' }));
    store.saveMemoryNote(note({ id: 'm_deploy', text: 'Deploys go through scripts/deploy.sh with AWS_PROFILE=prod.' }));
    store.saveMemoryNote(note({ id: 'm_here', text: 'deploy notes from this very chat', conversationId: first.id }));
    store.saveMemoryNote(note({ id: 'm_far', text: 'deploy rules of another project', cwd: '/somewhere/else' }));

    await orchestrator.send(first.id, 'How do we deploy?');
    await finish(first.id);
    const turn1 = calls.find((c) => c.name === 'Alice')!;
    expect(turn1.systemPrompt).toContain('<memory_notes>\n- [m_pin] everywhere · user · the user');
    expect(turn1.prompt).toContain('<recalled_memory>\n- [m_deploy] everywhere');
    expect(turn1.prompt).not.toContain('m_here');
    expect(turn1.prompt).not.toContain('m_far');
    expect(turn1.prompt).not.toContain('m_pin');
    expect(store.get(first.id)!.agentState.a!.seen).toContain('memory:m_deploy');
    expect(store.memoryNote('m_deploy')?.usedAt).toBeGreaterThan(0);

    // The same session is not given it again.
    calls.length = 0;
    await orchestrator.send(first.id, 'And deploy to staging?');
    await finish(first.id);
    const turn2 = calls.find((c) => c.name === 'Alice')!;
    expect(turn2.sessionId).toBe('session-Alice');
    expect(turn2.prompt).not.toContain('<recalled_memory>');
  });

  it("updates a note's card in the reply that saved it when the user changes it", async () => {
    const conv = conversation({ mode: 'relay' });
    fake.reply = () => 'ok\n<remember>Tabs, not spaces.</remember>';
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    const [n] = orchestrator.memory.view().notes;
    orchestrator.memory.edit(n!.id, { state: 'archived' });
    const card = () => agentMessages(store.get(conv.id)!)[0]!.parts.find((p) => p.type === 'memory');
    expect(card()).toMatchObject({ notes: [{ id: n!.id, status: 'archived' }] });
    orchestrator.memory.remove(n!.id);
    expect(card()).toMatchObject({ notes: [{ id: n!.id, status: 'deleted' }] });
  });

  it('is on in a new install, with nothing turned on: members are told of it, project notes activate and everywhere notes wait for review', async () => {
    const was = CONFIG.longTermMemory;
    store.saveMemoryMeta('{}');
    CONFIG.longTermMemory = true;
    try {
      expect(orchestrator.memory.config.enabled).toBe(true);
      const conv = conversation({ mode: 'relay' });
      fake.reply = () =>
        'Noted.\n<remember basis="user">Releases go out on Fridays.</remember>\n<remember scope="project" basis="user">Build uses vite.</remember>';
      await orchestrator.send(conv.id, 'We release on Fridays and build with vite.');
      await finish(conv.id);
      expect(calls.find((c) => c.name === 'Alice')!.systemPrompt).toContain('# Long-term memory');
      expect(textOf(agentMessages(store.get(conv.id)!)[0]!)).toBe('Noted.');
      expect(orchestrator.memory.view().notes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ text: 'Releases go out on Fridays.', state: 'pending' }),
          expect.objectContaining({ text: 'Build uses vite.', cwd: conv.settings.cwd, state: 'active' }),
        ]),
      );
    } finally {
      CONFIG.longTermMemory = was;
    }
  });

  it('leaves a switch the user never changed to the environment: a tidying keeps its report, never the switches', async () => {
    const was = CONFIG.longTermMemory;
    store.saveMemoryMeta('{}');
    CONFIG.longTermMemory = true;
    try {
      store.saveMemoryNote(note({ id: 'm_1', text: 'one', author: { kind: 'agent', name: 'Alice', provider: 'claude' } }));
      // A tidying that fails and one that works each record how it went.
      fake.tidyReply = 'not json';
      orchestrator.memory.tidyNow();
      await vi.waitFor(() => expect(orchestrator.memory.tidying).toBe(false));
      expect(orchestrator.memory.view().lastTidy?.error).toBeTruthy();
      fake.tidyReply = JSON.stringify({ changes: [{ op: 'pin', id: 'm_1' }], summary: 'Pinned one.' });
      orchestrator.memory.tidyNow();
      await vi.waitFor(() => expect(orchestrator.memory.tidying).toBe(false));
      expect(orchestrator.memory.view().lastTidy).toMatchObject({ changes: 1 });
      expect(JSON.parse(store.memoryMeta()!).settings).toEqual({});
      // RELAY_LONG_TERM_MEMORY=off after a restart: off, as nothing the user chose says otherwise.
      CONFIG.longTermMemory = false;
      expect(orchestrator.memory.config.enabled).toBe(false);
      // Only what the user changes is theirs.
      orchestrator.memory.updateSettings({ review: true });
      expect(JSON.parse(store.memoryMeta()!).settings).toEqual({ review: true });
      expect(orchestrator.memory.config).toMatchObject({ enabled: false, review: true, autoTidy: true });
    } finally {
      CONFIG.longTermMemory = was;
    }
  });

  it('leaves the blocks and says nothing about memory while it is off', async () => {
    orchestrator.memory.updateSettings({ enabled: false });
    store.saveMemoryNote(note({ id: 'm_pin', text: 'pinned', pinned: 'user' }));
    const conv = conversation({ mode: 'relay' });
    fake.reply = () => 'x\n<remember>kept as text</remember>';
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    expect(textOf(agentMessages(store.get(conv.id)!)[0]!)).toContain('<remember>kept as text</remember>');
    expect(calls.find((c) => c.name === 'Alice')!.systemPrompt).not.toContain('Long-term memory');
    expect(orchestrator.memory.view().notes).toHaveLength(1);
  });

  it(`has the lead agent tidy once ${MEMORY_LIMITS.tidyAfterChanges} notes changed, checking them against their source`, async () => {
    const conv = conversation({ mode: 'relay' });
    const blocks = Array.from({ length: MEMORY_LIMITS.tidyAfterChanges }, (_, i) => `<remember scope="project">fact ${i}</remember>`).join(
      '\n',
    );
    fake.reply = () => `Saved them.\n${blocks}`;
    let release!: () => void;
    fake.tidyGate = new Promise((r) => (release = r));
    fake.tidyReply = '';
    conv.messages.push({
      id: 'fix',
      author: { kind: 'user' },
      autoFix: { attempt: 1, of: 3 },
      createdAt: 1,
      status: 'done',
      parts: [{ type: 'text', text: 'Automatic check retry' }],
    });
    await orchestrator.send(conv.id, 'Please remember these facts');
    await finish(conv.id);
    await vi.waitFor(() => expect(orchestrator.memory.tidying).toBe(true));
    const ids = orchestrator.memory.view().notes.map((n) => n.id);
    fake.tidyReply = JSON.stringify({
      changes: [
        { op: 'merge', ids: [ids[0], ids[1]], text: 'facts 0 and 1' },
        { op: 'remove', id: ids[2], reason: 'not worth keeping' },
        { op: 'pin', id: ids[3] },
      ],
      summary: 'Merged two, set one aside.',
    });
    release();
    await vi.waitFor(() => expect(orchestrator.memory.tidying).toBe(false));

    const tidier = calls.find((c) => c.name === 'tidier')!;
    expect(tidier).toMatchObject({ stateKey: 'memory', freshState: true, permission: 'read-only' });
    expect(tidier.prompt).not.toContain('Automatic check retry');
    expect(tidier.prompt).toContain('<notes>');
    expect(tidier.prompt).toContain('<message from="user">\nPlease remember these facts\n</message>');
    expect(tidier.prompt).toContain('<message from="@Alice">\nSaved them.');
    const view = orchestrator.memory.view();
    expect(view.lastTidy).toMatchObject({ changes: 3, summary: 'Merged two, set one aside.' });
    expect(view.changedSinceTidy).toBe(0);
    expect(view.notes.find((n) => n.text === 'facts 0 and 1')).toMatchObject({
      author: { kind: 'lead', provider: 'claude' },
      conversationId: conv.id,
    });
    expect(view.notes.find((n) => n.id === ids[2])).toMatchObject({ state: 'archived', reason: 'not worth keeping' });
    expect(view.notes.find((n) => n.id === ids[3])?.pinned).toBe('lead');
    // The cards in the reply say which were set aside.
    const card = agentMessages(store.get(conv.id)!)[0]!.parts.find((p) => p.type === 'memory');
    expect(
      card &&
        card.type === 'memory' &&
        card.notes
          .filter((n) => n.status === 'archived')
          .map((n) => n.id)
          .sort(),
    ).toEqual([ids[0], ids[1], ids[2]].sort());

    // Not again so soon, however many notes change.
    calls.length = 0;
    await orchestrator.send(conv.id, 'more');
    await finish(conv.id);
    expect(orchestrator.memory.tidying).toBe(false);
    expect(calls.some((c) => c.name === 'tidier')).toBe(false);
  });

  it('keeps the card of a reply that passed but saved a note, and tells the next teammate what it saved', async () => {
    const conv = conversation({ mode: 'roundtable', permission: 'read-only' });
    fake.reply = (name) => (name === 'Alice' ? '[PASS]\n<remember>Nothing to add, but the CI runs on Node 24.</remember>' : undefined);
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    const [alice] = agentMessages(store.get(conv.id)!);
    expect(alice!.passed).toBe(true);
    expect(alice!.parts.find((p) => p.type === 'memory')).toMatchObject({ notes: [{ op: 'saved', status: 'pending' }] });
    expect(calls.find((c) => c.name === 'Bob')!.prompt).toContain('[PASS]\n\n<memory_saved>\n- saved [');
  });

  it('keeps the notes a failed reply finished writing', async () => {
    const conv = conversation({ mode: 'relay' });
    fake.inTurn = async (_name, o) => {
      o.onEvent({ type: 'text', text: 'Half done.\n<remember>Kept from a reply that failed.</remember>\n' });
      o.onEvent({ type: 'text_end' });
    };
    fake.fail = () => new Error('rate limited');
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    const [reply] = agentMessages(store.get(conv.id)!);
    expect(reply!.status).toBe('error');
    expect(textOf(reply!)).toBe('Half done.');
    expect(orchestrator.memory.view().notes.map((n) => n.text)).toEqual(['Kept from a reply that failed.']);
  });

  it('offers a recalled note again after a turn that failed', async () => {
    store.saveMemoryNote(note({ id: 'm_deploy', text: 'Deploys go through scripts/deploy.sh.' }));
    const conv = conversation({ mode: 'relay' });
    fake.fail = (name, sessionId) =>
      name === 'Alice' && !sessionId && calls.filter((c) => c.name === 'Alice').length === 1 ? new Error('rate limited') : undefined;
    await orchestrator.send(conv.id, 'How do we deploy?');
    await finish(conv.id);
    expect(store.get(conv.id)!.agentState.a?.seen ?? []).not.toContain('memory:m_deploy');
    await orchestrator.send(conv.id, 'And again: how do we deploy?');
    await finish(conv.id);
    const alice = calls.filter((c) => c.name === 'Alice');
    expect(alice).toHaveLength(2);
    for (const c of alice) expect(c.prompt).toContain('[m_deploy]');
  });

  it('sets aside the notes of a reply that Retry takes away', async () => {
    const conv = conversation({ mode: 'relay' });
    let n = 0;
    fake.reply = () => (++n === 1 ? 'ok\n<remember>A wrong guess.</remember>' : 'ok');
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    const [first] = agentMessages(store.get(conv.id)!);
    await orchestrator.retry(conv.id, first!.id);
    await finish(conv.id);
    expect(orchestrator.memory.view().notes).toMatchObject([{ text: 'A wrong guess.', state: 'archived' }]);
    expect(agentMessages(store.get(conv.id)!).flatMap((m) => m.parts.filter((p) => p.type === 'memory'))).toEqual([]);
  });

  it('stops a tidying when memory is switched off, and one that started by itself when automatic tidying is, but not for another switch', async () => {
    store.saveMemoryNote(note({ id: 'm_1', text: 'one', author: { kind: 'agent', name: 'Alice', provider: 'claude' } }));
    let release!: () => void;
    fake.tidyGate = new Promise((r) => (release = r));
    // The user's own tidying goes on through other switches, automatic tidying's among them.
    orchestrator.memory.tidyNow();
    orchestrator.memory.updateSettings({ review: true });
    orchestrator.memory.updateSettings({ autoTidy: false });
    expect(orchestrator.memory.tidying).toBe(true);
    orchestrator.memory.updateSettings({ enabled: false });
    await vi.waitFor(() => expect(orchestrator.memory.tidying).toBe(false));
    release();
    expect(orchestrator.memory.view().lastTidy).toBeUndefined();
  });

  it('records why a tidying failed, and refuses Tidy up now while it is off or has nothing to tidy', async () => {
    expect(() => orchestrator.memory.tidyNow()).toThrow();
    store.saveMemoryNote(note({ id: 'm_1', text: 'one', author: { kind: 'agent', name: 'Alice', provider: 'claude' } }));
    fake.tidyReply = 'not json';
    orchestrator.memory.tidyNow();
    expect(() => orchestrator.memory.tidyNow()).toThrow();
    await vi.waitFor(() => expect(orchestrator.memory.tidying).toBe(false));
    expect(orchestrator.memory.view().lastTidy?.error).toBeTruthy();
    orchestrator.memory.updateSettings({ enabled: false });
    expect(() => orchestrator.memory.tidyNow()).toThrow();
  });

  it('records memory-recalled disclosure on fresh turns (pinned + recalled) and only newly recalled notes on resumed turns', async () => {
    store.saveMemoryNote(note({ id: 'm_pin', text: 'Always reply concisely.', pinned: 'user', kind: 'preference' }));
    store.saveMemoryNote(note({ id: 'm_deploy', text: 'Production deploys use scripts/deploy.sh.', kind: 'fact' }));
    store.saveMemoryNote(note({ id: 'm_staging', text: 'Staging runs on the release-v2 cluster.', kind: 'temporary' }));

    const conv = conversation({ mode: 'relay' });
    fake.reply = () => 'Got it, using scripts/deploy.sh.';
    await orchestrator.send(conv.id, 'How should we deploy to production?');
    await finish(conv.id);

    const [firstReply] = agentMessages(store.get(conv.id)!);
    const firstRecalled = firstReply!.parts.find(
      (p): p is Extract<MessagePart, { type: 'memory-recalled' }> => p.type === 'memory-recalled',
    );
    expect(firstRecalled).toBeDefined();
    expect(firstRecalled!.notes).toEqual([
      expect.objectContaining({ id: 'm_pin', source: 'pinned', scope: 'global', kind: 'preference', basis: 'user' }),
      expect.objectContaining({ id: 'm_deploy', source: 'recalled', scope: 'global', kind: 'fact', basis: 'user' }),
    ]);

    // Resumed turn: pinned note is NOT repeated; only the newly recalled staging note appears.
    fake.reply = () => 'Staging is on release-v2.';
    await orchestrator.send(conv.id, 'Which cluster does staging run on?');
    await finish(conv.id);

    const replies = agentMessages(store.get(conv.id)!);
    const secondRecalled = replies[1]!.parts.find(
      (p): p is Extract<MessagePart, { type: 'memory-recalled' }> => p.type === 'memory-recalled',
    );
    expect(secondRecalled).toBeDefined();
    expect(secondRecalled!.notes).toEqual([
      expect.objectContaining({ id: 'm_staging', source: 'recalled', scope: 'global', kind: 'temporary' }),
    ]);

    // Resumed turn with no newly matched notes: no memory-recalled part attached.
    fake.reply = () => 'Hello!';
    await orchestrator.send(conv.id, 'Hi there');
    await finish(conv.id);

    const thirdReply = agentMessages(store.get(conv.id)!)[2]!;
    expect(thirdReply.parts.find((p) => p.type === 'memory-recalled')).toBeUndefined();
  });

  it('does not attach memory-recalled when memory is off and keeps PASS replies marked passed', async () => {
    store.saveMemoryNote(note({ id: 'm_pin', text: 'Always run tests.', pinned: 'user' }));
    const conv = conversation({ mode: 'relay' });
    fake.reply = () => '[PASS]';
    await orchestrator.send(conv.id, 'Nothing for you yet');
    await finish(conv.id);

    const [passReply] = agentMessages(store.get(conv.id)!);
    expect(passReply!.passed).toBe(true);
    expect(passReply!.parts.some((p) => p.type === 'memory-recalled')).toBe(true);

    // Turning memory off prevents any memory-recalled disclosure on subsequent chats.
    orchestrator.memory.updateSettings({ enabled: false });
    const convOff = conversation({ mode: 'relay' });
    fake.reply = () => 'Done.';
    await orchestrator.send(convOff.id, 'Run tests');
    await finish(convOff.id);
    const [offReply] = agentMessages(store.get(convOff.id)!);
    expect(offReply!.parts.some((p) => p.type === 'memory-recalled')).toBe(false);
  });

  it('handles memory-recalled segments cleanly for typing indicator, PASS filtering, focus reading, and deduplication', () => {
    const pinned = note({ id: 'm_1', text: 'Pinned note', pinned: 'user', cwd: '/repo/app' });
    const recalled = note({ id: 'm_2', text: 'Recalled note', groupId: 'grp_1' });
    // Deduplicates if the same id appears in both pinned and recalled.
    const collected = collectTurnRecalledNotes(true, true, [pinned], [pinned, recalled]);
    expect(collected).toHaveLength(2);
    expect(collected[0]).toMatchObject({ id: 'm_1', source: 'pinned', scope: 'project', cwd: '/repo/app' });
    expect(collected[1]).toMatchObject({ id: 'm_2', source: 'recalled', scope: 'group', groupId: 'grp_1' });
    expect(
      mergeRecalledMemoryNotes(collected, [collected[0]!, { id: 'm_3', text: 'Third', source: 'recalled', scope: 'global' }]),
    ).toHaveLength(3);

    const parts: MessagePart[] = [{ type: 'memory-recalled', notes: collected }];
    const segs = segments(parts, true);
    expect(segs).toHaveLength(1);
    expect(segs[0]!.kind).toBe('memory-recalled');
    // Live reply with only memory-recalled still shows the typing indicator until the agent writes.
    expect(shownSegments(segs, false, true).typing).toBe(true);
    // Passed reply hides memory-recalled disclosure.
    expect(shownSegments(segs, true, false).shown).toEqual([]);
    // Focus reading folds memory-recalled in the detail layer.
    expect(segmentLayer('memory-recalled', false)).toBe('detail');
  });

  it('still allows automatic retry and fresh-session recovery when pinned or recalled memory is attached before a pre-output failure', async () => {
    settings.setLimits({ turnRetries: 1 });
    try {
      store.saveMemoryNote(note({ id: 'm_pin', text: 'Always reply in bullet points.', pinned: 'user' }));
      store.saveMemoryNote(note({ id: 'm_deploy', text: 'Deploy with scripts/deploy.sh.' }));
      const conv = conversation({ mode: 'relay' });

      // 1. Fresh turn fails transiently before any agent output: agentSaid() must stay false so turnRetries retries and succeeds.
      let attemptCount = 0;
      fake.fail = () => (++attemptCount === 1 ? new Error('HTTP 503 service unavailable') : undefined);
      fake.reply = () => 'Recovered on retry.';
      await orchestrator.send(conv.id, 'First question');
      await finish(conv.id);

      expect(attemptCount).toBe(2);
      const [firstReply] = agentMessages(store.get(conv.id)!);
      expect(firstReply!.status).toBe('done');
      expect(textOf(firstReply!)).toBe('Recovered on retry.');
      const firstRecalledParts = firstReply!.parts.filter((p) => p.type === 'memory-recalled');
      expect(firstRecalledParts).toHaveLength(1);
      expect((firstRecalledParts[0] as Extract<MessagePart, { type: 'memory-recalled' }>).notes.map((n) => n.id)).toEqual(['m_pin']);

      // 2. Resumed turn fails with stale session before any output while a recalled note is attached:
      // freshSessionRetry() must NOT be blocked by memory-recalled, and the fresh retry replaces the disclosure cleanly.
      let secondCalls = 0;
      fake.fail = (_name, sessionId) => (++secondCalls === 1 && sessionId ? new Error('no conversation found with session id') : undefined);
      fake.reply = () => 'Recovered with fresh session.';
      await orchestrator.send(conv.id, 'How do we deploy?');
      await finish(conv.id);

      expect(secondCalls).toBe(2);
      const secondReply = agentMessages(store.get(conv.id)!)[1]!;
      expect(secondReply.status).toBe('done');
      expect(textOf(secondReply)).toBe('Recovered with fresh session.');
      const secondRecalled = secondReply.parts.find(
        (p): p is Extract<MessagePart, { type: 'memory-recalled' }> => p.type === 'memory-recalled',
      );
      expect(secondRecalled).toBeDefined();
      expect(secondRecalled!.notes.map((n) => ({ id: n.id, source: n.source }))).toEqual([
        { id: 'm_pin', source: 'pinned' },
        { id: 'm_deploy', source: 'recalled' },
      ]);
    } finally {
      settings.setLimits({ turnRetries: 0 });
    }
  });
});
