import { projectTitleKey } from '../shared/taskDepends';
import type { PlannedThread } from '../shared/types';

/*
 * The board's editor for one chat of the lead member's plan (`PlanThreadEditor`, design 10.8, "首席成員的規劃"):
 * the plan's chats as the dependency picker takes them (each by its place in the plan, which an edit never moves),
 * and what Save checks before it asks the server, which checks the same (`editPlannedThread()` in
 * `src/server/projectPlan.ts`).
 */

/** A title as the server keeps it: its spaces made one, trimmed. */
export const cleanTitle = (title: string) => title.replace(/\s+/g, ' ').trim();

/** The plan's chats as the picker's tasks: each one's id is its place in the plan. */
export function planTasks(threads: readonly PlannedThread[]): { id: string; title: string }[] {
  return threads.map((thread, index) => ({ id: String(index), title: thread.title }));
}

/** What each chat of the plan depends on, by place (a title no chat has left out). */
export function planGraph(threads: readonly PlannedThread[]): Map<string, string[]> {
  const at = new Map(threads.map((thread, index) => [projectTitleKey(thread.title), String(index)]));
  return new Map(
    threads.map((thread, index) => [String(index), (thread.dependsOn ?? []).flatMap((title) => at.get(projectTitleKey(title)) ?? [])]),
  );
}

/** The titles of the chats at these places, in the plan's order. */
export function planTitles(threads: readonly PlannedThread[], ids: readonly string[]): string[] {
  return threads.filter((_, index) => ids.includes(String(index))).map((thread) => thread.title);
}

/**
 * How many of the plan's other chats name chat `index` by its title, `title`, in their first message or what they
 * handle: those whose words a rename can carry along (`renameMentions`).
 */
export function mentioning(threads: readonly PlannedThread[], index: number, title: string): number {
  if (!title) return 0;
  return threads.filter((thread, i) => i !== index && (thread.message.includes(title) || thread.purpose.includes(title))).length;
}

/**
 * Why chat `index` cannot be called `title`: another chat of the plan is (`inPlan`), or, once renamed, a task the
 * project has (`inProject`: its start would be refused). Case and spaces are ignored, as the server ignores them.
 */
export function planTitleProblem(
  threads: readonly PlannedThread[],
  index: number,
  title: string,
  projectTitles: readonly string[],
): 'inPlan' | 'inProject' | undefined {
  const key = projectTitleKey(title);
  if (!key) return undefined;
  if (threads.some((thread, i) => i !== index && projectTitleKey(thread.title) === key)) return 'inPlan';
  const renamed = key !== projectTitleKey(threads[index]?.title ?? '');
  return renamed && projectTitles.some((other) => projectTitleKey(other) === key) ? 'inProject' : undefined;
}

/** Whether the chat as edited is what it was: Save then only closes the editor. */
export function samePlanned(before: PlannedThread, after: PlannedThread): boolean {
  const on = (thread: PlannedThread) => [...(thread.dependsOn ?? [])].map(projectTitleKey).sort().join('\n');
  return before.title === after.title && before.purpose === after.purpose && before.message === after.message && on(before) === on(after);
}
