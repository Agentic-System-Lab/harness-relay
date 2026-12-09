/**
 * The board's editor for one chat of the lead member's plan (`src/web/planEdit.ts`): the plan's chats as the
 * dependency picker takes them, the title checks Save makes before asking the server, and the other chats whose
 * words a rename can carry along.
 */
import { describe, expect, it } from 'vitest';
import { closesLoop } from '../src/shared/taskDepends';
import type { PlannedThread } from '../src/shared/types';
import { cleanTitle, mentioning, planGraph, planTasks, planTitleProblem, planTitles, samePlanned } from '../src/web/planEdit';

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

  it('counts the other chats that name it in their first message or what they handle', () => {
    expect(mentioning(plan, 0, 'Write the rules')).toBe(1);
    expect(mentioning(plan, 1, 'Build the page')).toBe(1);
    expect(mentioning(plan, 2, 'Test the game')).toBe(0);
    expect(mentioning(plan, 0, '')).toBe(0);
  });

  it('knows an edit that changes nothing, what it depends on in any order and case', () => {
    expect(samePlanned(plan[1]!, { ...plan[1]!, dependsOn: ['Write the rules'] })).toBe(true);
    expect(samePlanned(plan[0]!, { ...plan[0]!, dependsOn: [] })).toBe(true);
    expect(samePlanned(plan[0]!, { ...plan[0]!, message: 'Other' })).toBe(false);
    expect(samePlanned(plan[1]!, { ...plan[1]!, dependsOn: [] })).toBe(false);
  });
});
