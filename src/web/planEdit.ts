import { projectTitleKey, renameTitleMentions, titleMentions } from '../shared/taskDepends';
import { PROJECT_PLAN_LIMITS, TASK_LIMITS, type PlannedThread } from '../shared/types';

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

/** The titles chat `index`'s may be part of, whose words are theirs: the plan's other chats' and the project's tasks'. */
const otherTitles = (threads: readonly PlannedThread[], index: number, projectTitles: readonly string[]) => [
  ...threads.filter((_, i) => i !== index).map((thread) => thread.title),
  ...projectTitles,
];

/**
 * How many of the plan's other chats name chat `index` in their first message or what they handle, as the server
 * reads it (`titleMentions()`: not inside another title that holds it, nor inside a word): those whose words a rename
 * can carry along (`renameMentions`).
 */
export function mentioning(threads: readonly PlannedThread[], index: number, projectTitles: readonly string[] = []): number {
  const title = threads[index]?.title ?? '';
  const others = otherTitles(threads, index, projectTitles);
  return threads.filter(
    (thread, i) =>
      i !== index && (titleMentions(thread.message, title, others).length || titleMentions(thread.purpose, title, others).length),
  ).length;
}

/**
 * The chat whose words would grow past a plan's limits if chat `index`'s new title, `title`, were carried into them,
 * which the server refuses rather than cut (`PlanEditTooLong`); none when they fit.
 */
export function mentionTooLong(
  threads: readonly PlannedThread[],
  index: number,
  title: string,
  projectTitles: readonly string[] = [],
): string | undefined {
  const from = threads[index]?.title ?? '';
  const others = otherTitles(threads, index, projectTitles);
  const grew = (text: string, max: number) => {
    const now = renameTitleMentions(text, from, title, others);
    return now !== text && [...now].length > max;
  };
  return threads.find(
    (thread, i) => i !== index && (grew(thread.message, PROJECT_PLAN_LIMITS.message) || grew(thread.purpose, TASK_LIMITS.purposeChars)),
  )?.title;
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

/**
 * A chat as its editor holds it: its words, and the plan's chats it depends on by place (as the picker takes them).
 * The editor keeps the one it began from, so that a newer plan reaching the page while it is open (another editor's
 * save, another page's, the board's poll) is merged into what the user has not changed (`rebaseDraft()`), and Save
 * names the version its fields come from: the server then refuses a save over anything the editor has not shown.
 */
export interface PlanDraft {
  title: string;
  purpose: string;
  message: string;
  depends: readonly string[];
}

/** Chat `index` of the plan as its editor holds it. */
export function planDraft(threads: readonly PlannedThread[], index: number): PlanDraft {
  const thread = threads[index];
  return {
    title: thread?.title ?? '',
    purpose: thread?.purpose ?? '',
    message: thread?.message ?? '',
    depends: planGraph(threads).get(String(index)) ?? [],
  };
}

const dependsKey = (depends: readonly string[]) => [...depends].sort().join('\n');

/** Whether two drafts hold the same. */
export function sameDraft(a: PlanDraft, b: PlanDraft): boolean {
  return a.title === b.title && a.purpose === b.purpose && a.message === b.message && dependsKey(a.depends) === dependsKey(b.depends);
}

/**
 * What an open editor holds once the chat it began from (`base`) is now `next`: each field the user has not changed
 * takes `next`'s, each one the user changed keeps theirs. `changed`: whether the chat itself changed meanwhile, which
 * the editor says.
 */
export function rebaseDraft(base: PlanDraft, next: PlanDraft, draft: PlanDraft): { draft: PlanDraft; changed: boolean } {
  const field = <K extends 'title' | 'purpose' | 'message'>(key: K) => (draft[key] === base[key] ? next[key] : draft[key]);
  return {
    draft: {
      title: field('title'),
      purpose: field('purpose'),
      message: field('message'),
      depends: dependsKey(draft.depends) === dependsKey(base.depends) ? next.depends : draft.depends,
    },
    changed: !sameDraft(base, next),
  };
}
