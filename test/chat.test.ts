import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TEAM_WORKTREE,
  type AgentConfig,
  type AgentWorktree,
  type ChatMessage,
  type ConversationSettings,
  type MessagePart,
} from '../src/shared/types';
import { ApiError, api, orCreateCwd } from '../src/web/api';
import { en } from '../src/web/locales/en';
import { zhTW } from '../src/web/locales/zh-TW';
import {
  activityCounts,
  approvalDisplayMode,
  approvalNeedsAttention,
  approvalOutcome,
  aroundNames,
  afterStreamError,
  applyStates,
  dedupeApprovals,
  effectiveApprovalStatus,
  isApprovalPending,
  isTeamResult,
  resultOwner,
  BOTTOM_SLACK,
  branchSource,
  BUTTON_HOLD_MS,
  buttonHeld,
  canDeleteFromChatMenu,
  chatDeleteConfirmKind,
  draftStatus,
  enterSends,
  focusBoxAfterAnswer,
  FOLLOW_AGAIN,
  followsAfterScroll,
  isImeComposing,
  isPathDetail,
  isSubagent,
  reviseRequest,
  revisedTeam,
  revisionOutcome,
  scrollSpot,
  segments,
  notePieces,
  savedCommandsKey,
  shownSegments,
  showsToEnd,
  summarizeApprovals,
  teamChanges,
  teamToEdit,
  teamTurns,
  thoughtTail,
  thoughtTitle,
  foldedDetail,
  FOLD_DETAIL_CHARS,
  restoredText,
  runningStep,
  subagentName,
  onlySwitches,
  savesSwitchesAlone,
  type ApprovalPart,
} from '../src/web/chat';
import type { Team } from '../src/web/components/TeamEditor';
import { clip, clipPath } from '../src/server/agents/types';

describe('Enter in a message box', () => {
  const key = (
    k: string,
    mods: Partial<{
      shiftKey: boolean;
      metaKey: boolean;
      ctrlKey: boolean;
      isComposing: boolean;
      keyCode: number;
      nativeEvent: { isComposing?: boolean; keyCode?: number };
    }> = {},
  ) => ({
    key: k,
    shiftKey: false,
    metaKey: false,
    ctrlKey: false,
    ...mods,
  });

  it('sends with a keyboard and mouse; Shift+Enter starts a new line', () => {
    expect(enterSends(key('Enter'), false)).toBe(true);
    expect(enterSends(key('Enter', { metaKey: true }), false)).toBe(true);
    expect(enterSends(key('Enter', { ctrlKey: true }), false)).toBe(true);
    expect(enterSends(key('Enter', { shiftKey: true }), false)).toBe(false);
    expect(enterSends(key('a'), false)).toBe(false);
  });

  it('starts a new line on a phone or tablet, where the send button sends', () => {
    expect(enterSends(key('Enter'), true)).toBe(false);
    expect(enterSends(key('Enter', { shiftKey: true }), true)).toBe(false);
    // A hardware keyboard on a tablet can still send with ⌘/Ctrl+Enter.
    expect(enterSends(key('Enter', { metaKey: true }), true)).toBe(true);
    expect(enterSends(key('Enter', { ctrlKey: true }), true)).toBe(true);
  });

  it('never sends during IME composition (Chromium/Firefox isComposing or Safari keyCode 229)', () => {
    expect(isImeComposing({ isComposing: true })).toBe(true);
    expect(isImeComposing({ nativeEvent: { isComposing: true } })).toBe(true);
    expect(isImeComposing({ isComposing: false, keyCode: 229 })).toBe(true);
    expect(isImeComposing({ nativeEvent: { isComposing: false, keyCode: 229 } })).toBe(true);
    expect(isImeComposing({ isComposing: false, keyCode: 13, nativeEvent: { isComposing: false, keyCode: 13 } })).toBe(false);

    for (const ime of [
      { isComposing: true },
      { nativeEvent: { isComposing: true } },
      { keyCode: 229 },
      { nativeEvent: { isComposing: false, keyCode: 229 } },
    ]) {
      expect(enterSends(key('Enter', ime), false)).toBe(false);
      expect(enterSends(key('Enter', { ...ime, metaKey: true }), false)).toBe(false);
      expect(enterSends(key('Enter', { ...ime, ctrlKey: true }), false)).toBe(false);
      expect(enterSends(key('Enter', { ...ime, metaKey: true }), true)).toBe(false);
    }
  });
});

describe('following new output in the messages', () => {
  // 2000px of messages in a 600px window: the bottom is at 1400.
  const at = (scrollTop: number, scrollHeight = 2000) => ({ scrollTop, scrollHeight, clientHeight: 600 });
  const was = (scrollTop: number, scrollHeight = 2000) => scrollSpot(at(scrollTop, scrollHeight));

  it('notes how far the list is scrolled and how far that is from the bottom', () => {
    expect(scrollSpot(at(1000))).toEqual({ top: 1000, distance: 400 });
  });

  it('follows once the reader reaches the bottom, give or take a fraction of a pixel', () => {
    expect(followsAfterScroll(false, was(1000), at(1400))).toBe(true);
    expect(followsAfterScroll(false, was(1000), at(1400 - BOTTOM_SLACK))).toBe(true);
    expect(followsAfterScroll(false, was(1000), at(1399.5))).toBe(true);
    // At the bottom without having moved: a short conversation, or the list already there.
    expect(followsAfterScroll(false, was(1400), at(1400))).toBe(true);
  });

  it('stops as soon as the reader scrolls up, however near the bottom', () => {
    expect(followsAfterScroll(true, was(1400), at(1380))).toBe(false);
    expect(followsAfterScroll(true, was(1400), at(1400 - BOTTOM_SLACK - 1))).toBe(false);
    expect(followsAfterScroll(true, was(1400), at(1300))).toBe(false);
  });

  it('does not take the browser moving the list up a pixel at the bottom for the reader scrolling up', () => {
    // At the bottom (1400), a line over the message box went a fraction of a pixel shorter: the browser moved
    // the list up a pixel. Before that scroll's event, "Still working" came over the box (32px): 33px up now.
    const lower = (scrollTop: number) => ({ scrollTop, scrollHeight: 2000, clientHeight: 568 });
    expect(followsAfterScroll(true, was(1400), lower(1399))).toBe(true);
    expect(followsAfterScroll(true, was(1400), lower(1400 - BOTTOM_SLACK))).toBe(true);
    // More than counts as the bottom is the reader's, and from short of the bottom however little.
    expect(followsAfterScroll(true, was(1400), lower(1400 - BOTTOM_SLACK - 1))).toBe(false);
    expect(followsAfterScroll(true, was(1400 - BOTTOM_SLACK - 1), lower(1400 - BOTTOM_SLACK - 2))).toBe(false);
    // Nor does it start following a reader who stopped at the bottom (opening an activity row there).
    expect(followsAfterScroll(false, was(1400), lower(1399))).toBe(false);
  });

  it('keeps following while more comes in below and the list has not moved', () => {
    // It scrolled to 1400 to follow; a reply grew by 200px before the next scroll event or resize.
    expect(followsAfterScroll(true, was(1400), at(1400, 2200))).toBe(true);
    // A reader who stopped following is not pulled down by more coming in either.
    expect(followsAfterScroll(false, was(1000), at(1000, 2200))).toBe(false);
  });

  it('follows again when the reader scrolls down to near the bottom while more comes in', () => {
    // The scroll stopped at the bottom as it was (1400), and a line more came in before its event.
    expect(followsAfterScroll(false, was(1000), at(1400, 2030))).toBe(true);
    expect(followsAfterScroll(false, was(1000), at(1400 - FOLLOW_AGAIN))).toBe(true);
  });

  it('still does not follow while the reader scrolls down short of that', () => {
    expect(followsAfterScroll(false, was(1000), at(1400 - FOLLOW_AGAIN - 1))).toBe(false);
    expect(followsAfterScroll(false, was(1000), at(1300))).toBe(false);
  });

  it('does not take the browser keeping the reader in place for the reader scrolling down', () => {
    // 40px up, and 200px grew above: the browser moved the list down 200px (scroll anchoring), still 40px up.
    expect(followsAfterScroll(false, was(1360), at(1560, 2200))).toBe(false);
    // WebKit rounds each such move by a pixel.
    expect(followsAfterScroll(false, was(1360), at(1561, 2200))).toBe(false);
  });

  it('keeps following when shorter messages leave it at the new bottom', () => {
    // A reply folded away: the browser moved the list up to its new bottom.
    expect(followsAfterScroll(true, was(1400), at(1200, 1800))).toBe(true);
  });

  it('shows the button to the end once the reader scrolled up, however little', () => {
    expect(showsToEnd(false, was(1000))).toBe(true);
    expect(showsToEnd(false, was(1400 - BOTTOM_SLACK - 1))).toBe(true);
    // Scrolled up, and more came in below while the reader reads.
    expect(showsToEnd(false, was(1000, 2400))).toBe(true);
  });

  it('shows it when more came in under what the reader opened at the end', () => {
    // Opening an activity row at the end stops following there; the row grew by 300px.
    expect(showsToEnd(false, was(1400))).toBe(false);
    expect(showsToEnd(false, was(1400, 2300))).toBe(true);
  });

  it('hides it at the end, and while the messages follow new output', () => {
    expect(showsToEnd(false, was(1400 - BOTTOM_SLACK))).toBe(false);
    expect(showsToEnd(false, was(1399.5))).toBe(false);
    // A short conversation: nothing to scroll.
    expect(showsToEnd(false, scrollSpot({ scrollTop: 0, scrollHeight: 600, clientHeight: 600 }))).toBe(false);
    // Following, between more coming in and the list moving down to it.
    expect(showsToEnd(true, was(1400, 2200))).toBe(false);
    expect(showsToEnd(true, was(1400))).toBe(false);
  });

  it('hides it as soon as the reader scrolls down to the end, or near it while more comes in', () => {
    // As ChatView decides on each scroll: whether it follows now, then whether the button shows.
    const after = (following: boolean, from: number, to: ReturnType<typeof at>) =>
      showsToEnd(followsAfterScroll(following, was(from), to), scrollSpot(to));
    expect(after(false, 1000, at(1400))).toBe(false);
    expect(after(false, 1000, at(1400, 2030))).toBe(false);
    // Short of that, still scrolled up.
    expect(after(false, 1000, at(1300))).toBe(true);
    // A scroll up while following stops it, and the button shows.
    expect(after(true, 1400, at(1380))).toBe(true);
  });
});

describe('when the event stream drops', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reports the HTTP status of a failed request', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'Conversation not found' }), { status: 404 }));
    const err = await api.getConversation('x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(404);
    expect((err as ApiError).message).toBe('Conversation not found');
  });

  it('keeps the error code the server sends', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'Not found: /x', code: 'cwd-missing' }), { status: 404 }));
    const err = (await api.getConversation('x').catch((e: unknown) => e)) as ApiError;
    expect(err.code).toBe('cwd-missing');
  });

  it('stops only when the conversation is gone', () => {
    expect(afterStreamError(new ApiError('Conversation not found', 404), true)).toBe('stop');
    expect(afterStreamError(new ApiError('Conversation not found', 404), false)).toBe('stop');
  });

  it('keeps retrying while the server restarts', () => {
    // Dev: the Vite proxy answers 502 / 500, and the browser gives up on a stream that got an error status.
    expect(afterStreamError(new ApiError('502 Bad Gateway', 502), true)).toBe('reconnect');
    // Production: the server is not reachable; the browser keeps retrying the stream by itself.
    expect(afterStreamError(new TypeError('Failed to fetch'), false)).toBe('wait');
    expect(afterStreamError(new TypeError('Failed to fetch'), true)).toBe('reconnect');
    // The conversation is still there.
    expect(afterStreamError(undefined, false)).toBe('wait');
    expect(afterStreamError(undefined, true)).toBe('reconnect');
  });
});

const result = (id: string, agentId: string, base: string, head: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  author: { kind: 'agent', agentId },
  createdAt: 0,
  status: 'done',
  parts: [],
  changes: [
    { root: '/r', base, head, files: [{ path: 'f', status: 'M', added: 1, deleted: 0 }], isolated: true, branch: `relay/c/${agentId}` },
  ],
  ...extra,
});

const worktree = (agentId: string, base: string, needsReset = false, root = '/r'): AgentWorktree => ({
  root,
  path: `/wt/${agentId}${root === '/r' ? '' : `-${root.slice(1)}`}`,
  branch: `relay/c/${agentId}`,
  base,
  needsReset,
});

describe('the conversation a branch comes from', () => {
  const branch = { fromId: 'c1', fromTitle: 'Old title', afterId: 'm1' };

  it('is named by its title now, by the one it had once it is deleted, and taken to be there until the list loads', () => {
    expect(branchSource(branch, [{ id: 'c1', title: 'Renamed' }])).toEqual({ title: 'Renamed', gone: false });
    expect(branchSource(branch, [{ id: 'c2', title: 'Other' }])).toEqual({ title: 'Old title', gone: true });
    expect(branchSource(branch, undefined)).toEqual({ title: 'Old title', gone: false });
  });
});

describe("the team's own worktree result", () => {
  /** A turn of `agentId` in the team's own worktree. */
  const teamResult = (id: string, agentId: string, base: string, head: string): ChatMessage => {
    const m = result(id, agentId, base, head);
    m.changes = [{ ...m.changes![0]!, branch: `relay/c/${TEAM_WORKTREE}` }];
    return m;
  };
  const team = (base: string, needsReset = false): AgentWorktree => ({
    ...worktree(TEAM_WORKTREE, base, needsReset),
    branch: `relay/c/${TEAM_WORKTREE}`,
  });

  it("is the team's, whoever wrote the turn: its latest reply there offers it, and is stale once applied", () => {
    const messages = [teamResult('a1', 'A', 'S1', 'h1'), teamResult('b1', 'B', 'h1', 'h2'), result('a2', 'A', 'S1', 'x')];
    expect(isTeamResult(messages[0]!.changes)).toBe(true);
    expect(isTeamResult(messages[2]!.changes)).toBe(false);
    expect(resultOwner(messages[1]!)).toBe(TEAM_WORKTREE);
    expect(resultOwner(messages[2]!)).toBe('A');
    expect([...applyStates(messages, { [TEAM_WORKTREE]: [team('S1')], A: [worktree('A', 'S1')] })]).toEqual([
      ['b1', 'available'],
      ['a2', 'available'],
    ]);
    expect(applyStates(messages, { [TEAM_WORKTREE]: [team('S1', true)] }).get('b1')).toBe('stale');
    // Its worktree was removed (the team writes in the folder again): nothing to apply.
    expect(applyStates(messages, {}).size).toBe(0);
  });

  it('is offered in a project’s chat whose worktree’s base moved since (a share, the project’s changes brought in)', () => {
    const messages = [teamResult('a1', 'A', 'S1', 'h1'), teamResult('b1', 'B', 'h1x', 'h2')];
    // Based on the project as it is now (P2), which no turn started from: the team's latest result all the same.
    expect(applyStates(messages, { [TEAM_WORKTREE]: [team('P2')] }).size).toBe(0);
    expect([...applyStates(messages, { [TEAM_WORKTREE]: [team('P2')] }, TEAM_WORKTREE)]).toEqual([['b1', 'available']]);
    expect(applyStates(messages, { [TEAM_WORKTREE]: [team('P2', true)] }, TEAM_WORKTREE).get('b1')).toBe('stale');
    expect(applyStates(messages, {}, TEAM_WORKTREE).size).toBe(0);
  });

  it('is not a result changed in the working directory itself, or made in an agent named like it', () => {
    const shared = teamResult('s', 'A', 'S1', 'x');
    shared.changes = [{ ...shared.changes![0]!, isolated: false }];
    expect(isTeamResult(shared.changes)).toBe(false);
    expect(isTeamResult(result('t', 'team', 'S1', 'x').changes)).toBe(false); // relay/c/team
    expect(isTeamResult(undefined)).toBe(false);
  });
});

describe('which worktree result can be applied', () => {
  it("offers each agent's latest result, including later rounds in the same worktree", () => {
    const messages = [result('a1', 'A', 'S1', 'h1'), result('b1', 'B', 'S1', 'k1'), result('a2', 'A', 'h1', 'h2')];
    const states = applyStates(messages, { A: [worktree('A', 'S1')], B: [worktree('B', 'S1')] });
    expect([...states]).toEqual([
      ['a2', 'available'],
      ['b1', 'available'],
    ]);
  });

  it('marks the latest result stale once a result was applied', () => {
    const states = applyStates([result('a1', 'A', 'S1', 'h1')], { A: [worktree('A', 'S1', true)] });
    expect(states.get('a1')).toBe('stale');
  });

  it('offers nothing from before the worktree was recreated (same branch, new base)', () => {
    // A result was applied, then the next parallel turn recreated the worktrees from snapshot S2;
    // A has made no changes since, so its old card must not offer Apply again.
    const messages = [result('a1', 'A', 'S1', 'h1'), result('b2', 'B', 'S2', 'k2')];
    const states = applyStates(messages, { A: [worktree('A', 'S2')], B: [worktree('B', 'S2')] });
    expect(states.has('a1')).toBe(false);
    expect(states.get('b2')).toBe('available');
  });

  it('ignores streaming replies, shared-directory changes and agents without a worktree', () => {
    const shared = result('s', 'A', 'S1', 'x');
    shared.changes = [{ ...shared.changes![0]!, isolated: false }];
    const messages = [
      result('a1', 'A', 'S1', 'h1'),
      shared,
      result('a2', 'A', 'h1', 'h2', { status: 'streaming' }),
      result('c1', 'C', 'S1', 'z'),
    ];
    const states = applyStates(messages, { A: [worktree('A', 'S1')] });
    expect([...states]).toEqual([['a1', 'available']]);
  });

  it('with several working directories: current only while every repository it changed is, stale once any worktree needs a reset', () => {
    const both = result('a1', 'A', 'S1', 'h1');
    both.changes = [...both.changes!, { ...both.changes![0]!, root: '/q', base: 'Q1', head: 'q1' }];
    const onlyQ = result('a2', 'A', 'S1', 'h1');
    onlyQ.changes = [{ ...onlyQ.changes![0]!, root: '/q', base: 'Q1', head: 'q2' }];
    const wts = (q: string, reset = false) => ({ A: [worktree('A', 'S1'), worktree('A', q, reset, '/q')] });
    expect(applyStates([both], wts('Q1')).get('a1')).toBe('available');
    // The worktree of /q was made again from another snapshot: the result is not in it any more.
    expect(applyStates([both], wts('Q2')).has('a1')).toBe(false);
    // A turn that changed /q only is the latest result.
    expect([...applyStates([both, onlyQ], wts('Q1'))]).toEqual([['a2', 'available']]);
    expect(applyStates([both], wts('Q1', true)).get('a1')).toBe('stale');
  });
});

const settings: ConversationSettings = { mode: 'roundtable', rounds: 1, maxHops: 8, permission: 'edit', cwd: '/p', autoTeam: true };
const planning: Team = { agents: [], settings };
const designed: Team = {
  agents: [{ id: 'x', name: 'Builder', provider: 'codex', role: 'builds' }],
  settings: { ...settings, mode: 'parallel', rounds: 2, autoTeam: false },
};

describe('the team the team drawer edits', () => {
  const current = [{ id: 'a', name: 'Alice', provider: 'claude' as const, role: '' }];
  const proposal = [{ id: 'z', name: 'Zed', provider: 'codex' as const, role: 'New.' }];
  const conv = {
    agents: current,
    settings: { mode: 'roundtable' as const, rounds: 1, maxHops: 8, permission: 'edit' as const, cwd: '/p', autoTeam: true },
  };

  it("is the lead agent's design while it waits for confirmation, with how it takes turns", () => {
    const pending = {
      status: 'ready' as const,
      lead: { provider: 'claude' as const },
      agents: proposal,
      settings: { mode: 'relay' as const, rounds: 1, maxHops: 4 },
      awaitingConfirmation: true,
    };
    expect(teamToEdit(conv, pending)).toEqual({
      team: { agents: proposal, settings: { ...conv.settings, mode: 'relay', maxHops: 4 } },
      proposed: true,
    });
  });

  it('is the current team otherwise', () => {
    expect(teamToEdit(conv)).toEqual({ team: { agents: current, settings: conv.settings }, proposed: false });
  });
});

describe('the team drawer draft', () => {
  it('follows the team while the user has not edited it', () => {
    expect(draftStatus(planning, planning, designed)).toBe('refresh');
  });

  it('refuses to save an edited draft over a team that changed underneath', () => {
    const edited: Team = { ...planning, settings: { ...settings, permission: 'read-only' } };
    expect(draftStatus(planning, edited, designed)).toBe('conflict');
  });

  it('is not fooled by the same team sent again in another key order', () => {
    const resent: Team = {
      settings: { autoTeam: true, cwd: '/p', permission: 'edit', maxHops: 8, rounds: 1, mode: 'roundtable', approvals: undefined },
      agents: [],
    };
    const edited: Team = { ...planning, settings: { ...settings, rounds: 3 } };
    expect(draftStatus(planning, edited, resent)).toBe('same');
    // Just saved: the team now is the draft.
    expect(draftStatus(planning, edited, { ...edited })).toBe('refresh');
  });
});

describe("the lead agent's change in the team drawer", () => {
  const settings = {
    mode: 'roundtable' as const,
    rounds: 1,
    maxHops: 8,
    permission: 'edit' as const,
    cwd: '/work',
    approvals: 'deny' as const,
  };
  const alice: AgentConfig = {
    id: 'a',
    name: 'Alice',
    provider: 'claude',
    role: 'Lead.\n',
    model: '',
    effort: '',
    tools: { memory: false },
  };
  const bob: AgentConfig = { id: 'b', name: 'Bob', provider: 'codex', role: 'Build.', model: 'gpt-5' };
  const draft = { agents: [alice, bob], settings };
  /** The team as the server sends it back: empty values dropped, roles as the lead copied them. */
  const asServer = (a: AgentConfig): AgentConfig => ({
    ...a,
    role: a.role.trim(),
    model: a.model || undefined,
    effort: a.effort || undefined,
  });

  it("sends the members, how they take turns, and the drawer's permission and folder", () => {
    expect(teamTurns(draft)).toEqual({ agents: draft.agents, settings: { mode: 'roundtable', rounds: 1, maxHops: 8 } });
    expect(reviseRequest('add a tester', draft)).toEqual({
      request: 'add a tester',
      agents: draft.agents,
      settings: { mode: 'roundtable', rounds: 1, maxHops: 8, permission: 'edit', cwd: '/work' },
    });
  });

  it('sees no change in a team that works the same (empty model, space around a role)', () => {
    const back = { agents: draft.agents.map(asServer), settings: { mode: 'roundtable' as const, rounds: 1, maxHops: 8 } };
    expect(teamChanges(draft, revisedTeam(draft, back))).toEqual([]);
    // The drawer keeps its own members, so nothing looks edited afterwards.
    expect(revisedTeam(draft, back).agents[0]).toBe(alice);
    expect(revisionOutcome({ sent: draft, now: draft, blocked: false, revision: back })).toEqual({ kind: 'unchanged' });
  });

  it('lists every change: members added, removed, renamed, moved, with another role or model; order; mode and its count', () => {
    const tester: AgentConfig = { id: 't', name: 'Tester', provider: 'grok', role: 'Test.' };
    const after = revisedTeam(draft, {
      agents: [{ ...asServer(bob), name: 'Builder', provider: 'claude', model: 'opus', role: 'Build it all.' }, tester],
      settings: { mode: 'relay', rounds: 1, maxHops: 4 },
    });
    expect(teamChanges(draft, after)).toEqual([
      { kind: 'renamed', from: 'Bob', name: 'Builder' },
      { kind: 'cli', name: 'Builder', provider: 'claude' },
      { kind: 'role', name: 'Builder' },
      { kind: 'model', name: 'Builder' },
      { kind: 'added', name: 'Tester', provider: 'grok' },
      { kind: 'removed', name: 'Alice' },
      { kind: 'mode', mode: 'relay' },
      { kind: 'hops', maxHops: 4 },
    ]);
    const swapped = revisedTeam(draft, { agents: [bob, alice], settings: { mode: 'roundtable', rounds: 3, maxHops: 8 } });
    expect(teamChanges(draft, swapped)).toEqual([{ kind: 'order' }, { kind: 'rounds', rounds: 3 }]);
    // Only what is counted in the mode: hand-offs do not matter in roundtable.
    expect(
      teamChanges(draft, revisedTeam(draft, { agents: draft.agents, settings: { mode: 'roundtable', rounds: 1, maxHops: 20 } })),
    ).toEqual([]);
  });

  it('holds the button a moment after it switches, so a double-click or a late click on Stop does nothing', () => {
    expect(buttonHeld(undefined, 1_000)).toBe(false);
    expect(buttonHeld(1_000, 1_100)).toBe(true);
    expect(buttonHeld(1_000, 1_000 + BUTTON_HOLD_MS)).toBe(false);
  });

  it('moves the focus to the request box after an answer only when it would be lost', () => {
    expect(focusBoxAfterAnswer({ onPage: true, onButton: false, buttonDisabled: false })).toBe(true);
    expect(focusBoxAfterAnswer({ onPage: false, onButton: true, buttonDisabled: true })).toBe(true);
    // Still on the button, which can be used again; or elsewhere in the drawer.
    expect(focusBoxAfterAnswer({ onPage: false, onButton: true, buttonDisabled: false })).toBe(false);
    expect(focusBoxAfterAnswer({ onPage: false, onButton: false, buttonDisabled: true })).toBe(false);
  });

  it("shows the lead's team only when the drawer still has the team it changed, and can save it", () => {
    const revision = { agents: [alice, bob, { id: 't', name: 'Tester', provider: 'claude' as const, role: '' }], settings: draft.settings };
    const changed = revisionOutcome({ sent: draft, now: draft, blocked: false, revision });
    expect(changed).toMatchObject({ kind: 'changed', changes: [{ kind: 'added', name: 'Tester' }] });
    expect(changed.kind === 'changed' && changed.team.settings).toEqual(settings);
    // The drawer loaded another team meanwhile, or can no longer save its own.
    const reloaded = { ...draft, agents: [bob] };
    expect(revisionOutcome({ sent: draft, now: reloaded, blocked: false, revision })).toEqual({ kind: 'stale' });
    expect(revisionOutcome({ sent: draft, now: draft, blocked: true, revision })).toEqual({ kind: 'stale' });
  });
});

describe('creating a missing working directory', () => {
  const missing = new ApiError('Working directory not found: /x', 404, 'cwd-missing');

  it('asks only when the directory is missing, then sends again with createCwd', async () => {
    const calls: boolean[] = [];
    const ask = vi.fn(() => true);
    const result = await orCreateCwd(async (create) => {
      calls.push(create);
      if (!create) throw missing;
      return 'saved';
    }, ask);
    expect(result).toBe('saved');
    expect(calls).toEqual([false, true]);
    expect(ask).toHaveBeenCalledOnce();

    // No error: no question.
    const quiet = vi.fn(() => true);
    expect(await orCreateCwd(async () => 'ok', quiet)).toBe('ok');
    expect(quiet).not.toHaveBeenCalled();
  });

  it('passes on other errors and a refusal without sending again', async () => {
    const notFound = new ApiError('Conversation not found', 404);
    const call = vi.fn(async (_create: boolean): Promise<string> => {
      throw notFound;
    });
    const ask = vi.fn(() => true);
    await expect(orCreateCwd(call, ask)).rejects.toBe(notFound);
    expect(ask).not.toHaveBeenCalled();

    const refused = vi.fn(async (_create: boolean): Promise<string> => {
      throw missing;
    });
    await expect(orCreateCwd(refused, () => false)).rejects.toBe(missing);
    expect(refused).toHaveBeenCalledOnce();
  });
});

describe("an agent's work between its words", () => {
  const tool = (id: string, status: 'running' | 'done' | 'error' = 'done'): MessagePart => ({ type: 'tool', id, name: 'Bash', status });
  const think = (text: string): MessagePart => ({ type: 'thinking', text });
  const text = (t: string): MessagePart => ({ type: 'text', text: t });

  it('makes one activity row of tool calls and thinking that follow each other', () => {
    const segs = segments([
      text('Looking at the permission logic.'),
      tool('a'),
      think('**Checking callerSecrets**\nIt is read before the hash check.'),
      tool('b'),
      think('Next, the SQL pairs PR.'),
      tool('c', 'error'),
      text('Here is what I found.'),
    ]);
    expect(segs.map((s) => s.kind)).toEqual(['text', 'activity', 'text']);
    const activity = segs[1];
    if (activity.kind !== 'activity') throw new Error('expected activity');
    expect(activity.items.map((i) => i.kind)).toEqual(['tool', 'thinking', 'tool', 'thinking', 'tool']);
    expect(activity.key).toBe(1);
    expect(activity.last).toBe(false);
    expect(activityCounts(activity.items)).toEqual({ actions: 3, thoughts: 2, failed: 1 });
  });

  it('is not split by blank text or blank thinking, but is by plans and approvals', () => {
    const segs = segments([
      tool('a'),
      text('\n\n'),
      think('  '),
      tool('b'),
      { type: 'plan', entries: [{ text: 'Read the PR', status: 'in_progress' }] },
      tool('c'),
      { type: 'approval', id: 'x', kind: 'command', status: 'pending' } as MessagePart,
      think('Waiting.'),
    ]);
    expect(segs.map((s) => s.kind)).toEqual(['activity', 'todo', 'activity', 'approval', 'activity']);
    expect(segs.map((s) => (s.kind === 'activity' ? s.items.length : 0))).toEqual([2, 0, 1, 0, 1]);
  });

  it("keys the commands the chat's cards saved, so that a proposed schedule reads them again once one is saved", () => {
    const card = (status: 'proposed' | 'saved', commandId?: string) => ({
      parts: [
        {
          type: 'command' as const,
          id: 'k',
          folder: '/w',
          proposal: { name: 'post', run: 'true', hosts: [], secrets: [] },
          status,
          ...(commandId ? { commandId } : {}),
        },
      ],
    });
    expect(savedCommandsKey([card('proposed')])).toBe('');
    expect(savedCommandsKey([card('saved', 'c1')])).toBe('c1:post');
    expect(savedCommandsKey([{ parts: [{ type: 'text', text: 'hi' }] }])).toBe('');
  });

  it('shows the output a system note fences as a block, and a fence never closed as words', () => {
    expect(notePieces('Ran the fixed command "post" once: done.\n\nIts output (secrets masked):\n```\nposted joke 2\n```')).toEqual([
      { kind: 'text', text: 'Ran the fixed command "post" once: done.\n\nIts output (secrets masked):' },
      { kind: 'code', text: 'posted joke 2' },
    ]);
    // More backticks than the output has, as the server writes them; the output's own ``` stays in it.
    expect(notePieces('Output:\n````\na\n```\nb\n````')).toEqual([
      { kind: 'text', text: 'Output:' },
      { kind: 'code', text: 'a\n```\nb' },
    ]);
    expect(notePieces('A note.\n```\nnot closed')).toEqual([{ kind: 'text', text: 'A note.\n```\nnot closed' }]);
    expect(notePieces('Just words.')).toEqual([{ kind: 'text', text: 'Just words.' }]);
  });

  it("shows a note's card of a fixed command whose code changed, not one a server could not read again", () => {
    const segs = segments([
      text('The automation did not run the fixed command "post".'),
      { type: 'command-changed', commandId: 'c1', name: 'post', changed: ['post.py'] },
      { type: 'command-changed', commandId: '', name: '', changed: [] },
    ]);
    expect(segs.map((s) => s.kind)).toEqual(['text', 'command-changed']);
  });

  it("shows what Harness Relay noted about the turn (an MCP server left out of it) apart from the agent's words", () => {
    const segs = segments([{ type: 'notice', text: 'The MCP server "linear" was left out of this turn' }, tool('a'), text('Done.')]);
    expect(segs.map((s) => s.kind)).toEqual(['notice', 'activity', 'text']);
    expect(segs[0]).toEqual({ kind: 'notice', text: 'The MCP server "linear" was left out of this turn', key: 0 });
  });

  it('keeps those notes shown on a reply whose agent passed, and shows the agent thinking while only they are there', () => {
    const note = { type: 'notice' as const, text: 'The MCP server "linear" was left out of this turn' };
    const segs = segments([note, tool('a'), text('PASS')]);
    expect(shownSegments(segs, true, false).shown.map((s) => s.kind)).toEqual(['notice']);
    expect(shownSegments(segs, false, false).shown).toBe(segs);
    expect(shownSegments(segments([note]), false, true).typing).toBe(true);
    expect(shownSegments(segments([]), false, true).typing).toBe(true);
    expect(shownSegments(segs, false, true).typing).toBe(false);
    expect(shownSegments(segments([note]), false, false).typing).toBe(false);
  });

  it('shows a schedule the reply proposed as a card of its own, also on a reply whose agent passed', () => {
    const proposal = { type: 'schedule' as const, proposal: { text: 'Check CI', repeat: { kind: 'daily' as const, time: '08:00' } } };
    const segs = segments([text('PASS'), proposal]);
    expect(segs).toEqual([
      { kind: 'text', text: 'PASS', key: 0 },
      { kind: 'schedule', part: proposal, key: 1 },
    ]);
    expect(shownSegments(segs, true, false).shown.map((s) => s.kind)).toEqual(['schedule']);
    // One a server kept that this one could not read again has nothing to create: no card.
    expect(segments([{ type: 'schedule', proposal: { text: '', repeat: { kind: 'manual' } } }])).toEqual([]);
  });

  it('keeps its key while steps stream in, and marks the row that ends the message', () => {
    const first = segments([text('On it.'), tool('a', 'running')]);
    const later = segments([text('On it.'), tool('a'), think('Hmm.'), tool('b', 'running')]);
    expect(first[1]).toMatchObject({ kind: 'activity', key: 1, last: true });
    expect(later[1]).toMatchObject({ kind: 'activity', key: 1, last: true });
    expect(segments([tool('a'), text('Done.')])[0]).toMatchObject({ kind: 'activity', last: false });
  });

  it("folds a subagent's calls under the call that started it, one subagent within another, wherever they come", () => {
    const call = (id: string, more: Partial<Extract<MessagePart, { type: 'tool' }>> = {}): MessagePart => ({
      type: 'tool',
      id,
      name: 'Read',
      status: 'done',
      ...more,
    });
    const segs = segments([
      text('Let me look around.'),
      call('agent', { name: 'Agent', agent: 'Explore', model: 'haiku', status: 'running' }),
      call('c1', { parentId: 'agent' }),
      // The agent's own words between the subagent's calls do not take them out of it.
      text('While it looks, a note.'),
      call('c2', { parentId: 'agent', status: 'error' }),
      call('inner', { name: 'Agent', parentId: 'agent', agent: 'general-purpose', status: 'running' }),
      call('c3', { parentId: 'inner', status: 'running' }),
      // A call whose parent is not in the message stands on its own.
      call('lost', { parentId: 'elsewhere' }),
    ]);
    expect(segs.map((s) => s.kind)).toEqual(['text', 'activity', 'text', 'activity']);
    const [, first, , second] = segs;
    if (first.kind !== 'activity' || second.kind !== 'activity') throw new Error('expected activity');
    // The block holds the subagent alone, as one action; its calls are its own, and never the block's.
    expect(first.items.map((i) => (i.kind === 'tool' ? i.part.id : i.kind))).toEqual(['agent']);
    expect(activityCounts(first.items)).toEqual({ actions: 1, thoughts: 0, failed: 0 });
    const agent = first.items[0];
    if (agent.kind !== 'tool') throw new Error('expected a call');
    expect(isSubagent(agent)).toBe(true);
    expect(agent.steps?.map((i) => (i.kind === 'tool' ? i.part.id : i.kind))).toEqual(['c1', 'c2', 'inner']);
    expect(activityCounts(agent.steps ?? [])).toEqual({ actions: 3, thoughts: 0, failed: 1 });
    const inner = agent.steps?.[2];
    expect(inner?.kind === 'tool' && inner.steps?.map((i) => (i.kind === 'tool' ? i.part.id : i.kind))).toEqual(['c3']);
    expect(second.items.map((i) => (i.kind === 'tool' ? i.part.id : i.kind))).toEqual(['lost']);

    // Folded while it runs, the row shows the step the innermost subagent is on.
    const at = runningStep(first.items);
    expect(at?.agents).toEqual(['Explore', 'general-purpose']);
    expect(at?.part.id).toBe('c3');
    expect(subagentName(agent.part)).toBe('Explore');
  });

  it('shows a subagent between its calls by its own name, and an ordinary call as before', () => {
    const agent: MessagePart = { type: 'tool', id: 'a', name: 'Agent', agent: 'Explore', status: 'running' };
    const done: MessagePart = { type: 'tool', id: 'c1', name: 'Read', status: 'done', parentId: 'a' };
    const between = segments([agent, done])[0];
    if (between.kind !== 'activity') throw new Error('expected activity');
    expect(runningStep(between.items)).toEqual({ agents: [], part: agent });
    // A subagent the CLI did not name yet, with no calls of its own, is an ordinary call.
    const plain = segments([{ type: 'tool', id: 'x', name: 'Agent', status: 'running' }])[0];
    if (plain.kind !== 'activity') throw new Error('expected activity');
    expect(isSubagent(plain.items[0])).toBe(false);
    expect(subagentName({ type: 'tool', id: 'x', name: 'Agent', status: 'running' })).toBe('Agent');
    // Nothing at work: no step to show.
    const over = segments([tool('a'), tool('b', 'error')])[0];
    if (over.kind !== 'activity') throw new Error('expected activity');
    expect(runningStep(over.items)).toBeUndefined();
    // A subagent its CLI already ended while a call of its own still runs (a background one) is still at work.
    const background = segments([
      { ...agent, status: 'done' },
      { ...done, status: 'running' },
    ])[0];
    if (background.kind !== 'activity') throw new Error('expected activity');
    expect(runningStep(background.items)?.part.id).toBe('c1');
  });

  it('names a stretch of thinking by its first line and follows its latest line', () => {
    const t = '\n**Examining the hash check**\n\nThe hash is compared after\n## the secrets load\n';
    expect(thoughtTitle(t)).toBe('Examining the hash check');
    expect(thoughtTail(t)).toBe('the secrets load');
    expect(thoughtTitle('   ')).toBe('');
  });

  it("folds a long answered request's command to its first line and how many lines follow", () => {
    expect(foldedDetail('npm test')).toBeUndefined();
    expect(foldedDetail('  \n')).toBeUndefined();
    // Up to the limit, as it is: on one line, or a few short ones (space around it not counted).
    expect(foldedDetail(`\n  ${'x'.repeat(FOLD_DETAIL_CHARS)}\n`)).toBeUndefined();
    expect(foldedDetail('git add -A && \\\ngit commit -m x')).toBeUndefined();
    const long = `echo ${'y'.repeat(FOLD_DETAIL_CHARS)}`;
    expect(foldedDetail(long)).toEqual({ head: long, more: 0 });
    const body = `p.write_text(${JSON.stringify('z'.repeat(FOLD_DETAIL_CHARS))})`;
    const heredoc = `\npython3 - <<'EOF'\r\nfrom pathlib import Path\n\n${body}\nEOF\n`;
    expect(foldedDetail(heredoc)).toEqual({ head: "python3 - <<'EOF'", more: 4 });
  });

  it('tells a path apart from the other details a tool row shows', () => {
    const paths = [
      '/Users/me/repo/src/server/orchestrator.ts',
      'src/web/chat.ts',
      '~/notes',
      './build.sh',
      'app/(marketing)/[id]/page.tsx',
      'C:\\repo\\a.ts',
      '\\\\server\\share\\a.ts',
      // The server cut a long path's start: a path even with a space in it.
      '…/scratchpad/SKILL.md',
      '…/My Docs/a.ts',
      '…\\repo\\a.ts',
    ];
    for (const path of paths) expect(isPathDetail(path), path).toBe(true);
    const others = [
      'npm test',
      'git -C /repo status',
      'relay|handoff',
      'https://example.org/docs',
      'vitest mock timers',
      // A regex's escapes are not Windows paths.
      'capture\\(|track\\(',
      'foo\\.ts',
      // A command the server cut at its end: what is left of it is not a path.
      'F=/private/tmp/a/b/c/05-middle.md;…',
      '/private/tmp/' + 'a/'.repeat(70) + '…',
      'F=/private/tmp/a.md',
      'src/**/*.ts',
      // A path with a space in it that the server did not cut.
      '/Users/me/My Docs/a.ts',
    ];
    for (const other of others) expect(isPathDetail(other), other).toBe(false);
  });

  it('takes every long path the server cut for a path, and every other detail it cut for none', () => {
    const long = [
      '/private/tmp/' + 'folder-with-a-long-name/'.repeat(8) + 'grok-survey.mts',
      '/Users/me/Library/Application Support/' + 'some folder/'.repeat(14) + 'Control.log',
      `/repo/${'n'.repeat(200)}.ts`,
      `/${'f'.repeat(200)}/src/a.ts`,
      '/' + 'x'.repeat(200) + '/',
      'C:\\repo\\' + 'folder\\'.repeat(30) + 'a.ts',
    ];
    for (const path of long) {
      expect(path.length).toBeGreaterThan(160);
      expect(isPathDetail(clipPath(path)), path).toBe(true);
      // A command, a query or a pattern over the limit is cut at its end, and is no path.
      expect(isPathDetail(clip(path + ' --verbose')), path).toBe(false);
      expect(isPathDetail(clip(path.replace(/[\\/ ]/g, '_'))), path).toBe(false);
    }
  });
});

describe('text that comes into the message box', () => {
  it('puts a withdrawn message back ahead of what is typed, even when the box has the same words', () => {
    expect(restoredText('', { text: 'ok' })).toBe('ok');
    expect(restoredText('  ', { text: 'ok' })).toBe('ok');
    expect(restoredText('ok, and also this', { text: 'ok' })).toBe('ok\nok, and also this');
  });

  it("does not add a lead review's next step the box has already", () => {
    expect(restoredText('', { text: '@Bob add tests', once: true })).toBe('@Bob add tests');
    expect(restoredText('@Bob add tests', { text: '@Bob add tests', once: true })).toBe('@Bob add tests');
    expect(restoredText('and docs', { text: '@Bob add tests', once: true })).toBe('@Bob add tests\nand docs');
  });
});

describe("the team drawer's switches (lead review, steering)", () => {
  const team = (settings: Partial<ConversationSettings> = {}): Team => ({
    agents: [{ id: 'a1', name: 'Alice', provider: 'claude' } as AgentConfig],
    settings: { mode: 'roundtable', rounds: 1, maxHops: 8, permission: 'read-only', cwd: '/w', ...settings },
  });

  it('are saved on their own (also while the team replies) when they are all that changed', () => {
    expect(onlySwitches(team(), team({ leadReview: true }))).toEqual(['leadReview']);
    expect(onlySwitches(team({ leadReview: true }), { ...team(), settings: { ...team().settings, leadReview: undefined } })).toEqual([
      'leadReview',
    ]);
    expect(onlySwitches(team(), team({ steer: true }))).toEqual(['steer']);
    expect(onlySwitches(team({ steer: true }), team())).toEqual(['steer']);
    expect(onlySwitches(team(), team({ autoResume: true }))).toEqual(['autoResume']);
    expect(onlySwitches(team({ autoResume: true }), team())).toEqual(['autoResume']);
    expect(onlySwitches(team(), team({ leadReview: true, steer: true, autoResume: true }))).toEqual(['leadReview', 'steer', 'autoResume']);
    // Nothing changed, or something else changed too.
    expect(onlySwitches(team(), team())).toEqual([]);
    expect(onlySwitches(team(), team({ leadReview: true, rounds: 2 }))).toEqual([]);
    expect(onlySwitches(team(), team({ steer: true, mode: 'parallel' }))).toEqual([]);
    expect(onlySwitches(team(), team({ autoResume: true, rounds: 2 }))).toEqual([]);
    expect(onlySwitches(team(), { ...team({ leadReview: true }), agents: [] })).toEqual([]);
  });

  it('saves them alone only while the team replies and no design waits for confirmation', () => {
    const on = team({ leadReview: true, steer: true, autoResume: true });
    expect(savesSwitchesAlone(team(), on, true, false)).toEqual(['leadReview', 'steer', 'autoResume']);
    // Idle: the usual save, which also checks the rest.
    expect(savesSwitchesAlone(team(), on, false, false)).toEqual([]);
    // A design waits: saving confirms it, so the usual save.
    expect(savesSwitchesAlone(team(), on, true, true)).toEqual([]);
    expect(savesSwitchesAlone(team(), on, false, true)).toEqual([]);
  });
});

describe('aroundNames', () => {
  it("splits the folded team design's sentences around their names, the words after them kept in Chinese", () => {
    expect(aroundNames(en.plan.answered)).toEqual(['Answered: ', '']);
    expect(aroundNames(zhTW.plan.answered)).toEqual(['', ' 已回答']);
    expect(aroundNames(zhTW.plan.answering)).toEqual(['', ' 正在回答']);
    expect(aroundNames(zhTW.plan.confirmedTeam)).toEqual(['已確認團隊：', '']);
    for (const m of [en, zhTW])
      for (const s of [m.plan.answered, m.plan.answering, m.plan.confirmedTeam]) {
        const [before, after] = aroundNames(s);
        expect(before + '@A、@B' + after).toBe(s('@A、@B'));
      }
  });
});

describe('resolved approval grouping and deduplication across permission modes', () => {
  let seq = 0;
  const appr = (more: Partial<ApprovalPart> = {}): ApprovalPart => ({
    type: 'approval',
    id: `a${++seq}`,
    kind: 'other',
    tool: 'pages_focus',
    detail: '{"app":"com.apple.iWork.Pages"}',
    status: 'allowed',
    ...more,
  });
  const tool = (id: string): MessagePart => ({ type: 'tool', id, name: 'mcp__pages__focus', status: 'done' });
  const text = (t: string): MessagePart => ({ type: 'text', text: t });

  it('coalesces interleaved resolved approvals and tool calls without splitting activity into 1-action boxes', () => {
    // Models the screenshot scenario: 1 "Always allow" followed by repeated auto-allows interleaved with tool calls.
    const parts: MessagePart[] = [
      appr({ always: true }),
      appr({ always: true, auto: true }),
      tool('t1'),
      appr({ always: true, auto: true }),
      appr({ always: true, auto: true }),
      tool('t2'),
      appr({ always: true, auto: true }),
      tool('t3'),
      text('Done in Pages.'),
    ];
    const segs = segments(parts, true);
    expect(segs.map((s) => s.kind)).toEqual(['approvals', 'activity', 'text']);
    const group = segs[0]!;
    const act = segs[1]!;
    if (group.kind !== 'approvals' || act.kind !== 'activity') throw new Error('expected approvals and activity');
    expect(group.key).toBe(0);
    expect(act.key).toBe(2);
    expect(act.items).toHaveLength(3);
    expect(act.last).toBe(false);

    const deduped = dedupeApprovals(group.parts, true);
    expect(deduped).toHaveLength(2);
    expect(deduped[0]).toMatchObject({ outcome: 'allowedAlways', count: 1 });
    expect(deduped[1]).toMatchObject({ outcome: 'allowedAuto', count: 4 });
    expect(approvalDisplayMode(deduped.length)).toBe('group');
    expect(summarizeApprovals(group.parts, true)).toEqual({
      total: 5,
      allowed: 5,
      manual: 1,
      auto: 4,
      review: 0,
      denied: 0,
      withdrawn: 0,
      expired: 0,
    });
    expect(approvalNeedsAttention(group.parts, true)).toBe(false);
  });

  it('keeps live pending approvals standalone and splitting activity, while treating dead pending approvals on finished turns as expired', () => {
    const parts: MessagePart[] = [tool('t1'), appr({ status: 'pending' }), tool('t2')];
    const liveSegs = segments(parts, true);
    expect(liveSegs.map((s) => s.kind)).toEqual(['activity', 'approval', 'activity']);
    expect(isApprovalPending(parts[1] as ApprovalPart, true)).toBe(true);
    expect(effectiveApprovalStatus(parts[1] as ApprovalPart, true)).toBe('pending');
    expect(approvalOutcome(parts[1] as ApprovalPart, true)).toBe('pending');

    // On a finished reply, a lingering pending part is expired and coalesces alongside activity.
    const doneSegs = segments(parts, false);
    expect(doneSegs.map((s) => s.kind)).toEqual(['activity', 'approvals']);
    expect(isApprovalPending(parts[1] as ApprovalPart, false)).toBe(false);
    expect(effectiveApprovalStatus(parts[1] as ApprovalPart, false)).toBe('expired');
    expect(approvalOutcome(parts[1] as ApprovalPart, false)).toBe('expired');
    expect(approvalNeedsAttention([parts[1] as ApprovalPart], false)).toBe(true);
  });

  it('keeps activity.last true when resolved approvals follow activity in the final work stretch', () => {
    const parts: MessagePart[] = [
      tool('t1'),
      appr({ auto: true, always: true }),
      { type: 'thinking', text: 'Next step' },
      appr({ auto: true, always: true }),
    ];
    const segs = segments(parts, true);
    expect(segs.map((s) => s.kind)).toEqual(['activity', 'approvals']);
    expect(segs[0]!.kind === 'activity' && segs[0]!.last).toBe(true);
  });

  it('collapses repeated identical auto-allows (subsequent turn), lead approvals, and unattended refusals into a single inline row with count', () => {
    // 1. Subsequent turn after Always allow: all auto-allowed identically -> 1 unique entry (inline ×3).
    const autoParts = [appr({ auto: true, always: true }), appr({ auto: true, always: true }), appr({ auto: true, always: true })];
    const autoEntries = dedupeApprovals(autoParts);
    expect(autoEntries).toHaveLength(1);
    expect(autoEntries[0]!.count).toBe(3);
    expect(approvalDisplayMode(autoEntries.length)).toBe('inline');

    // 2. Approve for me: repeated identical lead-approved command with same reason -> inline ×2.
    const reviewParts = [
      appr({ kind: 'command', detail: 'npm test', review: { status: 'approved', reason: 'Runs project tests.' } }),
      appr({ kind: 'command', detail: 'npm test', review: { status: 'approved', reason: 'Runs project tests.' } }),
    ];
    expect(dedupeApprovals(reviewParts)).toHaveLength(1);
    expect(dedupeApprovals(reviewParts)[0]).toMatchObject({ outcome: 'reviewApproved', count: 2 });

    // 3. Different lead reasons keep distinct entries -> group mode.
    const distinctReviews = [
      appr({ kind: 'command', detail: 'npm test', review: { status: 'approved', reason: 'Runs unit tests.' } }),
      appr({ kind: 'command', detail: 'npm run build', review: { status: 'approved', reason: 'Builds UI bundle.' } }),
    ];
    expect(dedupeApprovals(distinctReviews)).toHaveLength(2);
    expect(approvalDisplayMode(dedupeApprovals(distinctReviews).length)).toBe('group');
    expect(summarizeApprovals(distinctReviews)).toMatchObject({ total: 2, allowed: 2, review: 2, auto: 0, manual: 0 });

    // 4. Read-only + Always allow edits across different files -> group mode.
    const edits = [
      appr({ kind: 'edit', detail: 'src/a.ts', always: true }),
      appr({ kind: 'edit', detail: 'src/b.ts', always: true, auto: true }),
      appr({ kind: 'edit', detail: 'src/c.ts', always: true, auto: true }),
    ];
    expect(dedupeApprovals(edits)).toHaveLength(3);
    expect(summarizeApprovals(edits)).toMatchObject({ total: 3, allowed: 3, manual: 1, auto: 2 });

    // 5. Unattended approvals:'deny' refusing multiple distinct actions -> group mode, notable = true.
    const refused = [
      appr({ kind: 'command', detail: 'rm -rf dist', status: 'denied', note: 'Refused automatically' }),
      appr({ kind: 'command', detail: 'git push', status: 'denied', note: 'Refused automatically' }),
    ];
    expect(dedupeApprovals(refused)).toHaveLength(2);
    expect(summarizeApprovals(refused)).toMatchObject({ total: 2, allowed: 0, denied: 2 });
    expect(approvalNeedsAttention(refused)).toBe(true);

    // 6. Mixed outcomes (Approve for me + user decline + CLI withdraw) -> preserves counts and flags attention.
    const mixed = [
      appr({ kind: 'command', detail: 'npm test', review: { status: 'approved', reason: 'Safe.' } }),
      appr({ kind: 'other', detail: '{"app":"Pages"}', always: true, auto: true }),
      appr({ kind: 'command', detail: 'npm publish', status: 'denied', note: 'Not yet' }),
      appr({ kind: 'command', detail: 'ls', status: 'withdrawn' }),
    ];
    expect(summarizeApprovals(mixed)).toEqual({
      total: 4,
      allowed: 2,
      manual: 0,
      auto: 1,
      review: 1,
      denied: 1,
      withdrawn: 1,
      expired: 0,
    });
    expect(approvalNeedsAttention(mixed)).toBe(true);
    expect(approvalDisplayMode(0)).toBe('empty');
  });

  it('guards chat header menu deletion against missing state or in-flight deletes and selects branch-aware prompts', () => {
    expect(canDeleteFromChatMenu({ hasConversation: true, hasHandler: true, deleting: false })).toBe(true);
    expect(canDeleteFromChatMenu({ hasConversation: false, hasHandler: true, deleting: false })).toBe(false);
    expect(canDeleteFromChatMenu({ hasConversation: true, hasHandler: false, deleting: false })).toBe(false);
    expect(canDeleteFromChatMenu({ hasConversation: true, hasHandler: true, deleting: true })).toBe(false);

    expect(chatDeleteConfirmKind(0)).toBe('plain');
    expect(chatDeleteConfirmKind(-1)).toBe('plain');
    expect(chatDeleteConfirmKind(1)).toBe('branched');
    expect(chatDeleteConfirmKind(3)).toBe('branched');
  });
});
