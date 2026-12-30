import { projectTitleKey, renameTitleMentions, titleMentions } from '../shared/taskDepends';
import {
  PROJECT_BRIEF_LIMITS,
  PROJECT_PLAN_LIMITS,
  TASK_LIMITS,
  type ProjectAdjustment,
  type ProjectAdjustmentPlan,
  type TaskThread,
} from '../shared/types';

/*
 * Pure client helpers for manually editing one proposed project adjustment (`AdjustmentItemEditor.tsx`):
 * dependency targets (both existing execution tasks and other proposed `add` items), live validation matching
 * `editAdjustmentItem()` in `src/server/projectAdjustments.ts`, bulk selection helpers, and version-safe draft rebasing.
 */

export const cleanAdjustmentText = (value: string) => value.replace(/\s+/g, ' ').trim();

/**
 * Whether the Project Adjustments panel shows the request/retry form: always available unless a review is
 * currently planning, an accepted batch is applying, or a reserved batch has failed openings waiting to retry
 * (`retryIds`), so the user can always request, retry, or refine adjustments without dismissing first.
 */
export function adjustmentShowsRequestForm(plan?: Pick<ProjectAdjustmentPlan, 'state' | 'retryIds'>): boolean {
  if (!plan) return true;
  if (plan.retryIds?.length) return false;
  return plan.state === 'failed' || plan.state === 'proposed';
}

/**
 * Whether the user may submit a new/retry adjustment review (`adjustment_can_request` in `bend/projects.bend`):
 * allowed when `adjustmentShowsRequestForm(plan)` holds and project clarification is not awaiting an answer.
 */
export function adjustmentCanRequest(plan?: Pick<ProjectAdjustmentPlan, 'state' | 'retryIds'>, clarificationPending = false): boolean {
  return !clarificationPending && adjustmentShowsRequestForm(plan);
}

/**
 * Restores the saved manual request into an empty input box when a review failed (e.g. after a reload or server
 * restart), never overwriting text the user already typed in the current tab.
 */
export function adjustmentRestoredRequest(
  currentInput: string,
  plan?: Pick<ProjectAdjustmentPlan, 'state' | 'request'>,
): string | undefined {
  if (plan?.state !== 'failed' || currentInput.trim()) return undefined;
  const saved = plan.request?.trim();
  return saved || undefined;
}

/**
 * Whether the local input holds the already-fulfilled manual request of a newly proposed review and should be
 * cleared so it is not silently re-sent on a subsequent click or blocking restoration of a later failed review.
 */
export function adjustmentClearedSubmittedRequest(currentInput: string, plan?: Pick<ProjectAdjustmentPlan, 'state' | 'request'>): boolean {
  if (plan?.state !== 'proposed') return false;
  const saved = plan.request?.trim();
  return Boolean(saved) && currentInput.trim() === saved;
}

/** Whether an adjustment item has user-editable action fields (`reopen` has none). */
export function adjustmentEditableKind(item: ProjectAdjustment): item is Exclude<ProjectAdjustment, { kind: 'reopen' }> {
  return item.kind === 'add' || item.kind === 'purpose' || item.kind === 'message' || item.kind === 'goal' || item.kind === 'brief';
}

/** Whether every proposed item is currently checked. */
export function allAdjustmentsSelected(items: readonly Pick<ProjectAdjustment, 'id'>[], selected: readonly string[]): boolean {
  return items.length > 0 && items.every((item) => selected.includes(item.id));
}

/** Toggles all proposed adjustment items on (when any is unchecked) or off (when all are already checked). */
export function toggleAllAdjustments(items: readonly Pick<ProjectAdjustment, 'id'>[], selected: readonly string[]): string[] {
  return allAdjustmentsSelected(items, selected) ? [] : items.map((item) => item.id);
}

/**
 * Identifies one proposed adjustment batch across manual edits: an edit rotates `plan.version` while keeping
 * `plan.at` and every item's `id`, whereas a new lead review produces new item IDs (and a new `at`).
 */
export function adjustmentProposalId(plan: Pick<ProjectAdjustmentPlan, 'at' | 'items'>): string {
  return `${plan.at}:${(plan.items ?? []).map((item) => item.id).join(',')}`;
}

export const threadDepId = (threadId: string) => `thread:${threadId}`;
export const addDepId = (itemId: string) => `add:${itemId}`;

/** All tasks an `add` adjustment may depend on: existing execution tasks first, then proposed `add` tasks. */
export function adjustmentDependsTasks(
  items: readonly ProjectAdjustment[],
  threads: readonly Pick<TaskThread, 'id' | 'title' | 'role'>[],
): { id: string; title: string }[] {
  const existing = threads.filter((th) => th.role !== 'discovery').map((th) => ({ id: threadDepId(th.id), title: th.title }));
  const proposed = items
    .filter((item): item is Extract<ProjectAdjustment, { kind: 'add' }> => item.kind === 'add')
    .map((item) => ({ id: addDepId(item.id), title: item.title }));
  return [...existing, ...proposed];
}

/** Dependency graph over existing execution tasks and proposed `add` items, keyed by picker IDs. */
export function adjustmentDependsGraph(
  items: readonly ProjectAdjustment[],
  threads: readonly Pick<TaskThread, 'id' | 'title' | 'role'>[],
): Map<string, string[]> {
  const tasks = adjustmentDependsTasks(items, threads);
  const byKey = new Map(tasks.map((task) => [projectTitleKey(task.title), task.id]));
  const graph = new Map<string, string[]>();
  for (const th of threads) {
    if (th.role !== 'discovery') graph.set(threadDepId(th.id), []);
  }
  for (const item of items) {
    if (item.kind !== 'add') continue;
    graph.set(
      addDepId(item.id),
      (item.dependsOn ?? []).flatMap((title) => {
        const dep = byKey.get(projectTitleKey(title));
        return dep ? [dep] : [];
      }),
    );
  }
  return graph;
}

/** Converts selected picker IDs back into canonical task titles in picker order. */
export function adjustmentDependsTitles(
  items: readonly ProjectAdjustment[],
  threads: readonly Pick<TaskThread, 'id' | 'title' | 'role'>[],
  ids: readonly string[],
): string[] {
  return adjustmentDependsTasks(items, threads)
    .filter((task) => ids.includes(task.id))
    .map((task) => task.title);
}

const otherTitles = (items: readonly ProjectAdjustment[], itemId: string, threads: readonly Pick<TaskThread, 'title'>[]) => [
  ...items.filter((item) => item.id !== itemId && item.kind === 'add').map((item) => item.title),
  ...threads.map((th) => th.title),
];

/** How many other suggestions in the batch mention `add` item `itemId`'s current title in their editable text. */
export function adjustmentMentioning(
  items: readonly ProjectAdjustment[],
  itemId: string,
  threads: readonly Pick<TaskThread, 'title'>[] = [],
): number {
  const current = items.find((item) => item.id === itemId);
  if (!current || current.kind !== 'add') return 0;
  const others = otherTitles(items, itemId, threads);
  return items.filter((item) => {
    if (item.id === itemId) return false;
    if (item.kind === 'add') {
      return titleMentions(item.message, current.title, others).length > 0 || titleMentions(item.purpose, current.title, others).length > 0;
    }
    if (item.kind === 'purpose') return titleMentions(item.purpose, current.title, others).length > 0;
    if (item.kind === 'message') return titleMentions(item.message, current.title, others).length > 0;
    if (item.kind === 'goal') return titleMentions(item.goal, current.title, others).length > 0;
    if (item.kind === 'brief') return titleMentions(item.brief, current.title, others).length > 0;
    return false;
  }).length;
}

/**
 * The first other suggestion whose text would exceed its length limit if `add` item `itemId`'s new title were
 * propagated into it (`renameMentions`), or `undefined` when all fit.
 */
export function adjustmentMentionTooLong(
  items: readonly ProjectAdjustment[],
  itemId: string,
  newTitle: string,
  threads: readonly Pick<TaskThread, 'title'>[] = [],
): string | undefined {
  const current = items.find((item) => item.id === itemId);
  if (!current || current.kind !== 'add') return undefined;
  const others = otherTitles(items, itemId, threads);
  const grew = (text: string, max: number, utf16 = false) => {
    const now = renameTitleMentions(text, current.title, newTitle, others);
    return now !== text && (utf16 ? now.length : [...now].length) > max;
  };
  return items.find((item) => {
    if (item.id === itemId) return false;
    if (item.kind === 'add') return grew(item.message, PROJECT_PLAN_LIMITS.message) || grew(item.purpose, TASK_LIMITS.purposeChars);
    if (item.kind === 'purpose') return grew(item.purpose, TASK_LIMITS.purposeChars);
    if (item.kind === 'message') return grew(item.message, TASK_LIMITS.messageChars);
    if (item.kind === 'goal') return grew(item.goal, TASK_LIMITS.goalChars, true);
    if (item.kind === 'brief') return grew(item.brief, PROJECT_BRIEF_LIMITS.briefChars, true);
    return false;
  })?.title;
}

/**
 * Why an `add` suggestion cannot be titled `title`: collides with another `add` suggestion (`inPlan`) or, once
 * renamed, with an existing task in the project (`inProject`).
 */
export function adjustmentTitleProblem(
  items: readonly ProjectAdjustment[],
  itemId: string,
  title: string,
  threads: readonly Pick<TaskThread, 'title'>[],
): 'inPlan' | 'inProject' | undefined {
  const key = projectTitleKey(title);
  if (!key) return undefined;
  if (items.some((item) => item.id !== itemId && item.kind === 'add' && projectTitleKey(item.title) === key)) return 'inPlan';
  const current = items.find((item) => item.id === itemId);
  const renamed = !current || key !== projectTitleKey(current.title);
  return renamed && threads.some((th) => projectTitleKey(th.title) === key) ? 'inProject' : undefined;
}

export interface AdjustmentDraft {
  title: string;
  purpose: string;
  message: string;
  goal: string;
  brief: string;
  depends: readonly string[];
}

export function adjustmentDraft(
  items: readonly ProjectAdjustment[],
  itemId: string,
  threads: readonly Pick<TaskThread, 'id' | 'title' | 'role'>[],
): AdjustmentDraft {
  const item = items.find((it) => it.id === itemId);
  if (!item) return { title: '', purpose: '', message: '', goal: '', brief: '', depends: [] };
  if (item.kind === 'add') {
    return {
      title: item.title,
      purpose: item.purpose,
      message: item.message,
      goal: '',
      brief: '',
      depends: adjustmentDependsGraph(items, threads).get(addDepId(item.id)) ?? [],
    };
  }
  if (item.kind === 'purpose') return { title: item.title, purpose: item.purpose, message: '', goal: '', brief: '', depends: [] };
  if (item.kind === 'message') return { title: item.title, purpose: '', message: item.message, goal: '', brief: '', depends: [] };
  if (item.kind === 'relay') return { title: item.title, purpose: '', message: item.message, goal: '', brief: '', depends: [] };
  if (item.kind === 'goal') return { title: item.title, purpose: '', message: '', goal: item.goal, brief: '', depends: [] };
  if (item.kind === 'brief') return { title: item.title, purpose: '', message: '', goal: '', brief: item.brief, depends: [] };
  return { title: item.title, purpose: '', message: '', goal: '', brief: '', depends: [] };
}

const dependsKey = (depends: readonly string[]) => [...depends].sort().join('\n');

export function sameAdjustmentDraft(a: AdjustmentDraft, b: AdjustmentDraft): boolean {
  return (
    a.title === b.title &&
    a.purpose === b.purpose &&
    a.message === b.message &&
    a.goal === b.goal &&
    a.brief === b.brief &&
    dependsKey(a.depends) === dependsKey(b.depends)
  );
}

/** Merges server updates into untouched editor fields while preserving user-modified fields. */
export function rebaseAdjustmentDraft(
  base: AdjustmentDraft,
  next: AdjustmentDraft,
  draft: AdjustmentDraft,
): { draft: AdjustmentDraft; changed: boolean } {
  const field = <K extends 'title' | 'purpose' | 'message' | 'goal' | 'brief'>(key: K) =>
    draft[key] === base[key] ? next[key] : draft[key];
  return {
    draft: {
      title: field('title'),
      purpose: field('purpose'),
      message: field('message'),
      goal: field('goal'),
      brief: field('brief'),
      depends: dependsKey(draft.depends) === dependsKey(base.depends) ? next.depends : draft.depends,
    },
    changed: !sameAdjustmentDraft(base, next),
  };
}

/** Whether submitting `after` changes nothing on `before` (so Save simply closes the editor). */
export function sameAdjustmentItem(
  before: ProjectAdjustment,
  after: { title?: string; purpose?: string; message?: string; goal?: string; brief?: string; dependsOn?: readonly string[] },
): boolean {
  if (before.kind === 'purpose') return before.purpose === after.purpose;
  if (before.kind === 'message') return before.message === after.message;
  if (before.kind === 'relay') return before.message === after.message;
  if (before.kind === 'goal') return before.goal === after.goal;
  if (before.kind === 'brief') return before.brief === after.brief;
  if (before.kind === 'add') {
    const on = (deps: readonly string[] | undefined) => [...(deps ?? [])].map(projectTitleKey).sort().join('\n');
    return (
      before.title === after.title &&
      before.purpose === after.purpose &&
      before.message === after.message &&
      on(before.dependsOn) === on(after.dependsOn)
    );
  }
  return true;
}
