import { describe, expect, it } from 'vitest';
import {
  addDepId,
  adjustmentCanRequest,
  adjustmentClearedSubmittedRequest,
  adjustmentDependsGraph,
  adjustmentDependsTasks,
  adjustmentDependsTitles,
  adjustmentDraft,
  adjustmentEditableKind,
  adjustmentMentionTooLong,
  adjustmentMentioning,
  adjustmentProposalId,
  adjustmentRestoredRequest,
  adjustmentShowsRequestForm,
  adjustmentTitleProblem,
  allAdjustmentsSelected,
  rebaseAdjustmentDraft,
  sameAdjustmentDraft,
  sameAdjustmentItem,
  threadDepId,
  toggleAllAdjustments,
} from '../src/web/adjustmentEdit';
import { PROJECT_BRIEF_LIMITS, PROJECT_PLAN_LIMITS, TASK_LIMITS, type ProjectAdjustment } from '../src/shared/types';

const threads = [
  { id: 't1', title: 'Write summary' },
  { id: 't2', title: 'Clarify scope', role: 'discovery' as const },
];

const items: ProjectAdjustment[] = [
  {
    id: 'a1',
    kind: 'add',
    title: 'API',
    purpose: 'Build the API',
    message: 'Implement the API endpoints.',
    dependsOn: ['Write summary'],
    reason: 'Backend needed',
  },
  {
    id: 'a2',
    kind: 'add',
    title: 'API docs',
    purpose: 'Document API',
    message: 'Wait for API, then write API docs.',
    dependsOn: ['API'],
    reason: 'Docs needed',
  },
  {
    id: 'p1',
    kind: 'purpose',
    threadId: 't1',
    title: 'Write summary',
    previous: 'Old remit',
    purpose: 'Summarize API output',
    reason: 'Scope changed',
  },
  {
    id: 'm1',
    kind: 'message',
    threadId: 't1',
    title: 'Write summary',
    message: 'Check API before finalizing.',
    reason: 'Task stalled',
  },
  {
    id: 'g1',
    kind: 'goal',
    title: 'Weekly report',
    previous: 'Write summary',
    goal: 'Write summary and ship API',
    reason: 'Scope expanded',
  },
  {
    id: 'b1',
    kind: 'brief',
    title: 'Weekly report',
    previous: '## Scope\n- Summary only',
    brief: '## Scope\n- Summary and API',
    reason: 'Align requirements spec',
  },
  {
    id: 'r1',
    kind: 'reopen',
    cardId: 'c1',
    title: 'Verify launch',
    reason: 'Regression found',
  },
];

describe('project adjustment editing helpers', () => {
  it('identifies editable adjustment kinds and stable proposal IDs across version rotations', () => {
    expect(items.map((item) => adjustmentEditableKind(item))).toEqual([true, true, true, true, true, true, false]);
    const idA = adjustmentProposalId({ at: 1000, items });
    const idB = adjustmentProposalId({ at: 1000, items: items.map((i) => ({ ...i })) });
    const idNew = adjustmentProposalId({
      at: 1000,
      items: items.map((i) => ({ ...i, id: `${i.id}-new` })),
    });
    expect(idA).toBe(idB);
    expect(idA).not.toBe(idNew);
  });

  it('supports one-click select all and deselect all helpers', () => {
    expect(allAdjustmentsSelected([], [])).toBe(false);
    expect(toggleAllAdjustments([], [])).toEqual([]);
    const allIds = items.map((item) => item.id);
    expect(allAdjustmentsSelected(items, [])).toBe(false);
    expect(allAdjustmentsSelected(items, ['a1', 'g1'])).toBe(false);
    expect(toggleAllAdjustments(items, [])).toEqual(allIds);
    expect(toggleAllAdjustments(items, ['a1', 'g1'])).toEqual(allIds);
    expect(allAdjustmentsSelected(items, allIds)).toBe(true);
    expect(toggleAllAdjustments(items, allIds)).toEqual([]);
  });

  it('builds dependency tasks and graph combining existing execution threads and proposed adds (excluding discovery)', () => {
    expect(adjustmentDependsTasks(items, threads)).toEqual([
      { id: threadDepId('t1'), title: 'Write summary' },
      { id: addDepId('a1'), title: 'API' },
      { id: addDepId('a2'), title: 'API docs' },
    ]);
    const graph = adjustmentDependsGraph(items, threads);
    expect(graph.get(threadDepId('t1'))).toEqual([]);
    expect(graph.get(addDepId('a1'))).toEqual([threadDepId('t1')]);
    expect(graph.get(addDepId('a2'))).toEqual([addDepId('a1')]);
    expect(graph.has(threadDepId('t2'))).toBe(false);
    expect(adjustmentDependsTitles(items, threads, [addDepId('a1'), threadDepId('t1')])).toEqual(['Write summary', 'API']);
  });

  it('detects title collisions with other adds and existing project tasks, ignoring unchanged titles', () => {
    expect(adjustmentTitleProblem(items, 'a1', 'api   docs', threads)).toBe('inPlan');
    expect(adjustmentTitleProblem(items, 'a1', 'WRITE SUMMARY', threads)).toBe('inProject');
    expect(adjustmentTitleProblem(items, 'a1', 'clarify scope', threads)).toBe('inProject');
    expect(adjustmentTitleProblem(items, 'a1', 'API', threads)).toBeUndefined();
    expect(adjustmentTitleProblem(items, 'a1', 'Backend API', threads)).toBeUndefined();
    expect(adjustmentTitleProblem(items, 'a1', '   ', threads)).toBeUndefined();
  });

  it('counts title mentions across other add, purpose, message, goal, and brief suggestions and catches length overflow', () => {
    expect(adjustmentMentioning(items, 'a1', threads)).toBe(5);
    expect(adjustmentMentioning(items, 'p1', threads)).toBe(0);
    const nearLimit: ProjectAdjustment[] = [
      items[0]!,
      {
        id: 'm-long',
        kind: 'message',
        threadId: 't1',
        title: 'Write summary',
        message: `${'x'.repeat(TASK_LIMITS.messageChars - 6)} API!`,
        reason: 'Near limit',
      },
    ];
    expect(adjustmentMentionTooLong(nearLimit, 'a1', 'Backend service', threads)).toBe('Write summary');
    expect(adjustmentMentionTooLong(nearLimit, 'a1', 'App', threads)).toBeUndefined();

    const nearAddPurposeLimit: ProjectAdjustment[] = [
      items[0]!,
      {
        id: 'a-long',
        kind: 'add',
        title: 'Docs',
        purpose: `${'p'.repeat(TASK_LIMITS.purposeChars - 4)} API`,
        message: 'Short',
        reason: 'Near purpose limit',
      },
    ];
    expect(adjustmentMentionTooLong(nearAddPurposeLimit, 'a1', 'Backend API', threads)).toBe('Docs');

    const nearAddMsgLimit: ProjectAdjustment[] = [
      items[0]!,
      {
        id: 'a-long-msg',
        kind: 'add',
        title: 'QA',
        purpose: 'Test',
        message: `${'m'.repeat(PROJECT_PLAN_LIMITS.message - 4)} API`,
        reason: 'Near message limit',
      },
    ];
    expect(adjustmentMentionTooLong(nearAddMsgLimit, 'a1', 'Backend API', threads)).toBe('QA');

    const nearGoalLimit: ProjectAdjustment[] = [
      items[0]!,
      {
        id: 'g-long',
        kind: 'goal',
        title: 'Weekly report',
        previous: 'Old',
        goal: `${'g'.repeat(TASK_LIMITS.goalChars - 4)} API`,
        reason: 'Near goal limit',
      },
    ];
    expect(adjustmentMentionTooLong(nearGoalLimit, 'a1', 'Backend API', threads)).toBe('Weekly report');

    const nearBriefLimit: ProjectAdjustment[] = [
      items[0]!,
      {
        id: 'b-long',
        kind: 'brief',
        title: 'Weekly report',
        previous: '',
        brief: `${'b'.repeat(PROJECT_BRIEF_LIMITS.briefChars - 4)} API`,
        reason: 'Near brief limit',
      },
    ];
    expect(adjustmentMentionTooLong(nearBriefLimit, 'a1', 'Backend API', threads)).toBe('Weekly report');
  });

  it('extracts drafts, detects no-op edits, and rebases untouched fields cleanly', () => {
    const base = adjustmentDraft(items, 'a1', threads);
    expect(base).toEqual({
      title: 'API',
      purpose: 'Build the API',
      message: 'Implement the API endpoints.',
      goal: '',
      brief: '',
      depends: [threadDepId('t1')],
    });
    expect(adjustmentDraft(items, 'g1', threads)).toEqual({
      title: 'Weekly report',
      purpose: '',
      message: '',
      goal: 'Write summary and ship API',
      brief: '',
      depends: [],
    });
    expect(adjustmentDraft(items, 'b1', threads)).toEqual({
      title: 'Weekly report',
      purpose: '',
      message: '',
      goal: '',
      brief: '## Scope\n- Summary and API',
      depends: [],
    });
    expect(sameAdjustmentDraft(base, { ...base })).toBe(true);
    expect(
      sameAdjustmentItem(items[0]!, {
        title: 'API',
        purpose: 'Build the API',
        message: 'Implement the API endpoints.',
        dependsOn: ['write  summary'],
      }),
    ).toBe(true);
    expect(sameAdjustmentItem(items[2]!, { purpose: 'Summarize API output' })).toBe(true);
    expect(sameAdjustmentItem(items[2]!, { purpose: 'Different' })).toBe(false);
    expect(sameAdjustmentItem(items[3]!, { message: 'Check API before finalizing.' })).toBe(true);
    expect(sameAdjustmentItem(items[3]!, { message: 'Updated nudge' })).toBe(false);
    expect(sameAdjustmentItem(items[4]!, { goal: 'Write summary and ship API' })).toBe(true);
    expect(sameAdjustmentItem(items[4]!, { goal: 'Different goal' })).toBe(false);
    expect(sameAdjustmentItem(items[5]!, { brief: '## Scope\n- Summary and API' })).toBe(true);
    expect(sameAdjustmentItem(items[5]!, { brief: '## Different' })).toBe(false);

    const next = { ...base, purpose: 'Server updated purpose', message: 'Server updated message', depends: [] };
    const userDraft = { ...base, message: 'User typed message' };
    const rebased = rebaseAdjustmentDraft(base, next, userDraft);
    expect(rebased.changed).toBe(true);
    expect(rebased.draft).toEqual({
      title: 'API',
      purpose: 'Server updated purpose',
      message: 'User typed message',
      goal: '',
      brief: '',
      depends: [],
    });

    // User-modified depends stays preserved while untouched fields merge; unchanged server item reports changed: false.
    const userChangedDeps = { ...base, depends: [addDepId('a2')] };
    expect(rebaseAdjustmentDraft(base, next, userChangedDeps).draft.depends).toEqual([addDepId('a2')]);
    expect(rebaseAdjustmentDraft(base, { ...base }, userDraft)).toEqual({ draft: userDraft, changed: false });
  });

  it('respects word boundaries and longer sibling titles for English and CJK mentions', () => {
    const guarded: ProjectAdjustment[] = [
      { id: 'a1', kind: 'add', title: 'API', purpose: '', message: 'Build API', reason: 'r' },
      { id: 'a2', kind: 'add', title: 'API docs', purpose: 'Write API docs', message: 'Check APIs and API docs.', reason: 'r' },
      { id: 'z1', kind: 'add', title: '前端', purpose: '', message: '做前端', reason: 'r' },
      { id: 'z2', kind: 'add', title: '前端測試', purpose: '跑前端測試', message: '完成前端後再跑前端測試', reason: 'r' },
    ];
    expect(adjustmentMentioning(guarded, 'a1', [])).toBe(0);
    expect(adjustmentMentioning(guarded, 'z1', [])).toBe(1);
  });

  it('keeps adjustment request available across empty, failed, and unreserved proposals, blocks active/reserved/clarification states, and restores failed manual requests without overwriting typed input', () => {
    expect(adjustmentShowsRequestForm(undefined)).toBe(true);
    expect(adjustmentShowsRequestForm({ state: 'failed' })).toBe(true);
    expect(adjustmentShowsRequestForm({ state: 'proposed' })).toBe(true);
    expect(adjustmentShowsRequestForm({ state: 'proposed', retryIds: [] })).toBe(true);
    expect(adjustmentShowsRequestForm({ state: 'proposed', retryIds: ['a1'] })).toBe(false);
    expect(adjustmentShowsRequestForm({ state: 'planning' })).toBe(false);
    expect(adjustmentShowsRequestForm({ state: 'applying' })).toBe(false);

    expect(adjustmentCanRequest(undefined, false)).toBe(true);
    expect(adjustmentCanRequest({ state: 'failed' }, false)).toBe(true);
    expect(adjustmentCanRequest({ state: 'proposed' }, false)).toBe(true);
    expect(adjustmentCanRequest({ state: 'proposed', retryIds: ['a1'] }, false)).toBe(false);
    expect(adjustmentCanRequest({ state: 'planning' }, false)).toBe(false);
    expect(adjustmentCanRequest({ state: 'applying' }, false)).toBe(false);
    expect(adjustmentCanRequest(undefined, true)).toBe(false);
    expect(adjustmentCanRequest({ state: 'failed' }, true)).toBe(false);
    expect(adjustmentCanRequest({ state: 'proposed' }, true)).toBe(false);

    expect(adjustmentRestoredRequest('', { state: 'failed', request: '遊戲也要能用手機玩' })).toBe('遊戲也要能用手機玩');
    expect(adjustmentRestoredRequest('   ', { state: 'failed', request: '  遊戲也要能用手機玩  ' })).toBe('遊戲也要能用手機玩');
    expect(adjustmentRestoredRequest('Already typed', { state: 'failed', request: '遊戲也要能用手機玩' })).toBeUndefined();
    expect(adjustmentRestoredRequest('', { state: 'failed', request: '   ' })).toBeUndefined();
    expect(adjustmentRestoredRequest('', { state: 'proposed', request: '遊戲也要能用手機玩' })).toBeUndefined();
    expect(adjustmentRestoredRequest('', undefined)).toBeUndefined();

    expect(adjustmentClearedSubmittedRequest('遊戲也要能用手機玩', { state: 'proposed', request: '遊戲也要能用手機玩' })).toBe(true);
    expect(adjustmentClearedSubmittedRequest('  遊戲也要能用手機玩  ', { state: 'proposed', request: '遊戲也要能用手機玩' })).toBe(true);
    expect(adjustmentClearedSubmittedRequest('New draft text', { state: 'proposed', request: '遊戲也要能用手機玩' })).toBe(false);
    expect(adjustmentClearedSubmittedRequest('遊戲也要能用手機玩', { state: 'failed', request: '遊戲也要能用手機玩' })).toBe(false);
    expect(adjustmentClearedSubmittedRequest('遊戲也要能用手機玩', { state: 'planning', request: '遊戲也要能用手機玩' })).toBe(false);
    expect(adjustmentClearedSubmittedRequest('', { state: 'proposed', request: '' })).toBe(false);
    expect(adjustmentClearedSubmittedRequest('遊戲也要能用手機玩', undefined)).toBe(false);
  });
});
