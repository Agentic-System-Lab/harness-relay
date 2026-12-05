/*
 * Which of a project's tasks depend on which (src/shared/taskDepends.ts): the loop check, what the server
 * refuses, and how a plan's or the lead member's new tasks keep the dependencies they name.
 */
import { describe, expect, it } from 'vitest';
import { closesLoop, dependsGraph, dependsProblem, keptDepends } from '../src/shared/taskDepends';
import { TASK_LIMITS } from '../src/shared/types';

const graph = dependsGraph([{ id: 'a' }, { id: 'b', dependsOn: ['a'] }, { id: 'c', dependsOn: ['b'] }, { id: 'd' }]);
const tasks = new Set(['a', 'b', 'c', 'd']);

describe('what tasks depend on', () => {
  it('finds a loop through any number of tasks, and none where there is none', () => {
    expect(closesLoop(graph, 'a', 'c')).toBe(true);
    expect(closesLoop(graph, 'a', 'b')).toBe(true);
    expect(closesLoop(graph, 'a', 'a')).toBe(true);
    expect(closesLoop(graph, 'c', 'a')).toBe(false);
    expect(closesLoop(graph, 'd', 'c')).toBe(false);
    // Tasks that share what they depend on are no loop.
    const diamond = dependsGraph([{ id: 'x' }, { id: 'y', dependsOn: ['x'] }, { id: 'z', dependsOn: ['x'] }]);
    expect(closesLoop(diamond, 'w', 'y')).toBe(false);
    expect(closesLoop(diamond, 'x', 'z')).toBe(true);
  });

  it('refuses a task of another project, its own task, a loop and too many; its own old ones replaced are no loop', () => {
    expect(dependsProblem(tasks, graph, 'd', ['c', 'a'])).toBeUndefined();
    expect(dependsProblem(tasks, graph, 'd', ['elsewhere'])).toBe('notInProject');
    expect(dependsProblem(tasks, graph, 'd', ['d'])).toBe('loop');
    expect(dependsProblem(tasks, graph, 'a', ['c'])).toBe('loop');
    // c depends on b: b depending on c instead of a is a loop; c depending on a instead of b is not.
    expect(dependsProblem(tasks, graph, 'b', ['c'])).toBe('loop');
    expect(dependsProblem(tasks, graph, 'c', ['a'])).toBeUndefined();
    // A new task (no id yet) closes no loop.
    expect(dependsProblem(tasks, graph, '', ['a', 'b', 'c'])).toBeUndefined();
    const many = Array.from({ length: TASK_LIMITS.dependsOn + 1 }, (_, i) => `t${i}`);
    const lots = new Set(many);
    expect(dependsProblem(lots, new Map(), 'x', many)).toBe('tooMany');
    expect(dependsProblem(lots, new Map(), 'x', many.slice(1))).toBeUndefined();
  });

  it('keeps the names of the new tasks’ dependencies in order, leaving out unknown, own, repeated and loop-closing ones', () => {
    const find = (name: string) => ({ One: 'k1', Two: 'k2', Three: 'k3', Old: 'old', 'old again': 'old' })[name];
    const kept = keptDepends(
      [
        { key: 'k1', dependsOn: ['Old', 'Nowhere', 'One', 'old again'] },
        { key: 'k2', dependsOn: ['One', 'Three'] },
        // Three depending on Two would close Two → Three → Two.
        { key: 'k3', dependsOn: ['Two', 'One'] },
      ],
      find,
    );
    expect(kept).toEqual([['Old'], ['One', 'Three'], ['One']]);
    const names = Array.from({ length: TASK_LIMITS.dependsOn + 2 }, (_, i) => `n${i}`);
    expect(keptDepends([{ key: 'k', dependsOn: names }], (name) => name)[0]).toEqual(names.slice(0, TASK_LIMITS.dependsOn));
  });
});
