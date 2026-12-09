import { TASK_LIMITS } from './types';

/*
 * Which of a project's tasks depend on which (`TaskThread.dependsOn`): a task depends only on other tasks of its
 * project, at most `TASK_LIMITS.dependsOn` of them, and never so that tasks would depend on each other in a loop.
 * The server checks what is set against these rules; the page uses them to offer only what it would accept.
 */

/** A task's title as tasks are told apart by: case and spaces ignored (a project never has two alike). */
export const projectTitleKey = (title: string) => title.toLowerCase().replace(/\s+/g, '');

/** What each task depends on, by id. */
export type DependsGraph = ReadonlyMap<string, readonly string[]>;

/** A project's tasks' dependencies, as the board lists them. */
export function dependsGraph(threads: readonly { id: string; dependsOn?: readonly string[] }[]): Map<string, readonly string[]> {
  return new Map(threads.map((thread) => [thread.id, thread.dependsOn ?? []]));
}

/** Whether `id` depending on `on` would close a loop: `on` is `id`, or depends on it already, directly or not. */
export function closesLoop(graph: DependsGraph, id: string, on: string): boolean {
  const seen = new Set<string>();
  const next = [on];
  while (next.length) {
    const task = next.pop()!;
    if (task === id) return true;
    if (seen.has(task)) continue;
    seen.add(task);
    next.push(...(graph.get(task) ?? []));
  }
  return false;
}

export type DependsProblem = 'notInProject' | 'loop' | 'tooMany';

/** What is wrong with task `id` (of a project whose tasks are `tasks`) depending on `dependsOn` in place of what it did, or nothing. */
export function dependsProblem(
  tasks: ReadonlySet<string>,
  graph: DependsGraph,
  id: string,
  dependsOn: readonly string[],
): DependsProblem | undefined {
  if (new Set(dependsOn).size > TASK_LIMITS.dependsOn) return 'tooMany';
  for (const on of dependsOn) if (!tasks.has(on) || on === id) return on === id ? 'loop' : 'notInProject';
  // Its own dependencies are replaced: only a path from one of the new ones back to it closes a loop.
  const others = new Map(graph);
  others.delete(id);
  return dependsOn.some((on) => closesLoop(others, id, on)) ? 'loop' : undefined;
}

/**
 * New tasks' dependencies by name (a plan's chats, the lead member's new tasks), each resolved by `find` to a
 * task's key (another new one, or one the project has) and kept in order while it closes no loop: one that
 * names no task, its own task or a task twice, and those past `TASK_LIMITS.dependsOn`, are left out.
 */
export function keptDepends(
  items: readonly { key: string; dependsOn: readonly string[] }[],
  find: (name: string) => string | undefined,
): string[][] {
  const graph = new Map<string, string[]>();
  return items.map(({ key, dependsOn }) => {
    const kept: string[] = [];
    const names: string[] = [];
    for (const name of dependsOn) {
      const on = find(name);
      if (on === undefined || kept.includes(on) || kept.length === TASK_LIMITS.dependsOn || closesLoop(graph, key, on)) continue;
      kept.push(on);
      names.push(name);
      graph.set(key, kept);
    }
    return names;
  });
}
