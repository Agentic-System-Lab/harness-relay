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

export type DependsProblem = 'notInProject' | 'loop' | 'tooMany' | 'discovery';

/**
 * What is wrong with task `id` (of a project whose tasks are `tasks`) depending on `dependsOn` in place of what it
 * did, or nothing. `disallowed`: ids in the project that cannot be depended on (requirements-clarification `discovery`
 * chats, which never enter task-review or release downstream openings).
 */
export function dependsProblem(
  tasks: ReadonlySet<string>,
  graph: DependsGraph,
  id: string,
  dependsOn: readonly string[],
  disallowed?: ReadonlySet<string>,
  maxDepends: number = TASK_LIMITS.dependsOn,
): DependsProblem | undefined {
  if (new Set(dependsOn).size > maxDepends) return 'tooMany';
  for (const on of dependsOn) {
    if (!tasks.has(on) || on === id) return on === id ? 'loop' : 'notInProject';
    if (disallowed?.has(on)) return 'discovery';
  }
  // Its own dependencies are replaced: only a path from one of the new ones back to it closes a loop.
  const others = new Map(graph);
  others.delete(id);
  return dependsOn.some((on) => closesLoop(others, id, on)) ? 'loop' : undefined;
}

/**
 * New tasks' dependencies by name (a plan's chats, the lead member's new tasks), each resolved by `find` to a
 * task's key (another new one, or one the project has) and kept in order while it closes no loop: one that
 * names no task, its own task or a task twice, and those past `maxDepends`, are left out.
 */
export function keptDepends(
  items: readonly { key: string; dependsOn: readonly string[] }[],
  find: (name: string) => string | undefined,
  maxDepends: number = TASK_LIMITS.dependsOn,
): string[][] {
  const graph = new Map<string, string[]>();
  return items.map(({ key, dependsOn }) => {
    const kept: string[] = [];
    const names: string[] = [];
    for (const name of dependsOn) {
      const on = find(name);
      if (on === undefined || kept.includes(on) || kept.length === maxDepends || closesLoop(graph, key, on)) continue;
      kept.push(on);
      names.push(name);
      graph.set(key, kept);
    }
    return names;
  });
}

/*
 * A task named in another's words (a planned chat's first message or what it handles), as a rename of the task can
 * carry along: chats tell each other their results by title. Only where the words name that task: never inside
 * another task's longer title that holds it ("API" in "API docs", 前端 in 前端測試), nor, in words written with
 * spaces, inside a longer word ("API" in "APIs"). Scripts written without spaces (Chinese, Japanese) have no word
 * edge to tell, so there only the other titles are told apart; Korean's particles written onto a name still name it.
 */

/** A letter or digit of a script written with spaces between words, where a name glued to one is part of a word. */
const SPACED = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Nd}_]/u;

/** The character (whole code point) that ends just before `at`, or ''. */
function charBefore(text: string, at: number): string {
  if (at <= 0) return '';
  const low = text.charCodeAt(at - 1);
  return at >= 2 && low >= 0xdc00 && low <= 0xdfff ? text.slice(at - 2, at) : text.slice(at - 1, at);
}

/** The character (whole code point) that starts at `at`, or ''. */
const charAt = (text: string, at: number): string => (at < text.length ? String.fromCodePoint(text.codePointAt(at)!) : '');

/** Two characters side by side that make one word. */
const glued = (a: string, b: string) => SPACED.test(a) && SPACED.test(b);

/**
 * Where `text` names the task called `title` (each place's start): every time it is written, but inside one of the
 * `others` (the other tasks' titles) that holds it, or glued to a letter of a word written with spaces.
 */
export function titleMentions(text: string, title: string, others: readonly string[]): number[] {
  if (!title) return [];
  const held: [number, number][] = [];
  for (const other of others) {
    if (other.length <= title.length || !other.includes(title)) continue;
    for (let at = text.indexOf(other); at >= 0; at = text.indexOf(other, at + 1)) held.push([at, at + other.length]);
  }
  const first = charAt(title, 0);
  const last = charBefore(title, title.length);
  const starts: number[] = [];
  for (let at = text.indexOf(title); at >= 0; at = text.indexOf(title, at + title.length)) {
    const end = at + title.length;
    if (held.some(([from, to]) => at < to && end > from)) continue;
    if (glued(charBefore(text, at), first) || glued(last, charAt(text, end))) continue;
    starts.push(at);
  }
  return starts;
}

/** `text` with each place that names the task called `from` (`titleMentions()`) changed to `to`. */
export function renameTitleMentions(text: string, from: string, to: string, others: readonly string[]): string {
  const starts = titleMentions(text, from, others);
  if (!starts.length) return text;
  let out = '';
  let after = 0;
  for (const at of starts) {
    out += text.slice(after, at) + to;
    after = at + from.length;
  }
  return out + text.slice(after);
}
