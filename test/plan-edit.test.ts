/**
 * The board's editor for one chat of the lead member's plan (`src/web/planEdit.ts`): the plan's chats as the
 * dependency picker takes them, the title checks Save makes before asking the server, the other chats whose words a
 * rename can carry along (and whether they would grow too long), and a newer plan merged into an open editor.
 */
import { describe, expect, it } from 'vitest';
import { closesLoop } from '../src/shared/taskDepends';
import type { PlannedThread } from '../src/shared/types';
import { PROJECT_PLAN_LIMITS } from '../src/shared/types';
import {
  cleanTitle,
  mentioning,
  mentionTooLong,
  planDraft,
  planGraph,
  planTasks,
  planTitleProblem,
  planTitles,
  rebaseDraft,
  sameDraft,
  samePlanned,
} from '../src/web/planEdit';

const plan: PlannedThread[] = [
  { title: 'Write the rules', purpose: 'Writes the rules', message: 'Write them, then tell Build the page.' },
  { title: 'Build the page', purpose: 'Builds from Write the rules', message: 'Wait for Write the rules.', dependsOn: ['write THE rules'] },
  { title: 'Test the game', purpose: '', message: 'Test it.', dependsOn: ['Build the page', 'Gone'] },
];

describe('the plan editor', () => {
  it('gives the picker each chat by its place, with what it depends on by place, a title no chat has left out', () => {
    expect(planTasks(plan)).toEqual([
      { id: '0', title: 'Write the rules' },
      { id: '1', title: 'Build the page' },
      { id: '2', title: 'Test the game' },
    ]);
    const graph = planGraph(plan);
    expect([...graph]).toEqual([
      ['0', []],
      ['1', ['0']],
      ['2', ['1']],
    ]);
    // The first chat may not depend on the last: the last depends on it, through the second.
    const rest = new Map(graph);
    rest.delete('0');
    expect(closesLoop(rest, '0', '2')).toBe(true);
    // Back to titles, in the plan's order whatever order they were picked in.
    expect(planTitles(plan, ['2', '0'])).toEqual(['Write the rules', 'Test the game']);
  });

  it('refuses a title another chat of the plan has, or, once renamed, a task the project has, ignoring case and spaces', () => {
    expect(planTitleProblem(plan, 0, 'build the  PAGE', [])).toBe('inPlan');
    expect(planTitleProblem(plan, 0, 'Ship it', ['ship IT'])).toBe('inProject');
    // Kept as it is: the user can still change its words (Start says a task has its name).
    expect(planTitleProblem(plan, 0, 'Write the rules', ['Write the rules'])).toBeUndefined();
    expect(planTitleProblem(plan, 0, 'Rules', ['Ship it'])).toBeUndefined();
    expect(planTitleProblem(plan, 0, '  ', ['Ship it'])).toBeUndefined();
    expect(cleanTitle('  Write\n the   rules ')).toBe('Write the rules');
  });

  it('counts the other chats that name it in their first message or what they handle, as the server reads them', () => {
    expect(mentioning(plan, 0)).toBe(1);
    expect(mentioning(plan, 1)).toBe(1);
    expect(mentioning(plan, 2)).toBe(0);
    expect(mentioning(plan, 3)).toBe(0);
    // Not inside another chat's or a project task's title that holds it, nor inside a word.
    const api: PlannedThread[] = [
      { title: 'API', purpose: '', message: 'Build it.' },
      { title: 'API docs', purpose: 'Documents APIs', message: 'Write API docs.' },
      { title: 'Release', purpose: '', message: 'Ship once API gateway is up.' },
    ];
    expect(mentioning(api, 0)).toBe(1);
    expect(mentioning(api, 0, ['API gateway'])).toBe(0);
  });

  it('names the chat whose words a carried rename would make too long', () => {
    const long: PlannedThread[] = [
      { title: 'A', purpose: '', message: 'Do A.' },
      { title: 'B', purpose: '', message: `${'x'.repeat(PROJECT_PLAN_LIMITS.message - 20)} after A END` },
      { title: 'C', purpose: 'After A', message: 'Then C.' },
    ];
    expect(mentionTooLong(long, 0, 'A much longer title')).toBe('B');
    expect(mentionTooLong(long, 0, 'A2')).toBeUndefined();
    expect(mentionTooLong(long, 2, 'A much longer title')).toBeUndefined();
  });

  it('merges a newer plan into an open editor: fields the user changed stay theirs, the others take the new words', () => {
    const base = planDraft(plan, 1);
    expect(base).toEqual({
      title: 'Build the page',
      purpose: 'Builds from Write the rules',
      message: 'Wait for Write the rules.',
      depends: ['0'],
    });
    // Another editor renamed the first chat, its words carried along; this one had changed its purpose only.
    const renamed = plan.map((thread, i) =>
      i === 1
        ? { ...thread, purpose: 'Builds from Rules', message: 'Wait for Rules.', dependsOn: ['Rules'] }
        : i === 0
          ? { ...thread, title: 'Rules' }
          : thread,
    );
    const next = planDraft(renamed, 1);
    expect(next.depends).toEqual(['0']);
    const draft = { ...base, purpose: 'Builds the game page' };
    expect(rebaseDraft(base, next, draft)).toEqual({
      draft: { ...next, purpose: 'Builds the game page' },
      changed: true,
    });
    // What it depends on is merged as a whole: the user's choice stays.
    expect(rebaseDraft(base, { ...next, depends: [] }, { ...base, depends: ['0', '2'] }).draft.depends).toEqual(['0', '2']);
    expect(rebaseDraft(base, { ...base, depends: [] }, base).draft.depends).toEqual([]);
    // Another chat changed only: nothing here moves, and the chat is not said to have changed (Save again).
    const other = planDraft(
      plan.map((thread, i) => (i === 2 ? { ...thread, message: 'Other' } : thread)),
      1,
    );
    expect(rebaseDraft(base, other, draft)).toEqual({ draft, changed: false });
    expect(sameDraft(base, { ...base, depends: [...base.depends] })).toBe(true);
    expect(sameDraft(base, { ...base, message: 'x' })).toBe(false);
  });

  it('knows an edit that changes nothing, what it depends on in any order and case', () => {
    expect(samePlanned(plan[1]!, { ...plan[1]!, dependsOn: ['Write the rules'] })).toBe(true);
    expect(samePlanned(plan[0]!, { ...plan[0]!, dependsOn: [] })).toBe(true);
    expect(samePlanned(plan[0]!, { ...plan[0]!, message: 'Other' })).toBe(false);
    expect(samePlanned(plan[1]!, { ...plan[1]!, dependsOn: [] })).toBe(false);
  });
});
