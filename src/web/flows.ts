import {
  CHECK_LIMITS,
  type AgentConfig,
  type CheckCommand,
  type CheckHook,
  type CheckList,
  type ConversationSchedule,
  type Mode,
  type ScheduleRepeat,
  type TeamPreset,
} from '../shared/types';
import { zonedParts } from '../shared/schedule';
import type { Messages } from './i18n';
import type { Team } from './components/TeamEditor';
import { describeRepeat, draftProblems, previewRuns, repeatOf, shownZone, type ScheduleDraft } from './schedule';

/*
 * The three-step creation flows (New automation and the automation window, a team template, team checks):
 * which step is complete, what each summary says, the next time an automation runs, and the drafts kept
 * while the user is away. Kept apart from the components so that it can be tested.
 */

/** A flow's steps: what, when or who, and the summary to confirm. */
export type FlowStep = 0 | 1 | 2;
export const FLOW_STEPS = 3;
export const LAST_STEP: FlowStep = 2;

/** A step number from anything kept (a draft from before the flows had steps has none). */
export function flowStep(n: unknown): FlowStep {
  return n === 1 || n === 2 ? n : 0;
}

// Automations ---------------------------------------------------------------

/** The three ways of saying when that the flow offers first; the others wait under "More settings". */
export const WHEN_CHOICES = ['daily', 'weekly', 'event'] as const;
export type WhenChoice = (typeof WHEN_CHOICES)[number];
export const OTHER_TIMES = ['once', 'interval', 'manual'] as const;

export function isWhenChoice(kind: ScheduleRepeat['kind']): kind is WhenChoice {
  return (WHEN_CHOICES as readonly string[]).includes(kind);
}

/** A new automation's form: every day at nine (the suggested time), the rest as a new form has it. */
export function newAutomationForm(form: ScheduleDraft): ScheduleDraft {
  return { ...form, kind: 'daily' };
}

/**
 * What keeps a step of the automation flow from going on: the message (and the goal, a command a
 * proposal named) on the first, the times on the second, everything on the last.
 */
export function scheduleStepProblems(d: ScheduleDraft, step: FlowStep, now: number, t: Messages): string[] {
  // No set times has no time to get wrong; a message there is only to be typed later.
  // Soft budget lives on the last step, so earlier steps are not blocked by an unfinished budget input.
  if (step === 0) return draftProblems({ ...d, kind: 'manual', budget: undefined }, now, t);
  if (step === 1) return draftProblems({ ...d, text: d.text.trim() || '-', goal: '', commandName: undefined, budget: undefined }, now, t);
  return draftProblems(d, now, t);
}

/** The first step that still has something to fix (the last one when none has). */
export function firstOpenStep(problems: (step: FlowStep) => string[]): FlowStep {
  for (const step of [0, 1] as const) if (problems(step).length) return step;
  return LAST_STEP;
}

/** "HH:MM" of a moment in a time zone (the browser's when none is given). */
function clock(ms: number, timeZone: string): string {
  const p = zonedParts(ms, timeZone);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

/** A day count from 1970 for a moment's date in a time zone: the days between two dates there. */
function dayNumber(ms: number, timeZone: string): number {
  const p = zonedParts(ms, timeZone);
  return Math.round(Date.UTC(p.year, p.month - 1, p.day) / 86_400_000);
}

/**
 * When a moment is, said as people say the next time: today or tomorrow at a time, a weekday this
 * week, else its date; in the schedule's time zone (the browser's when none is given).
 */
export function relativeWhen(ms: number, now: number, lang: string, t: Messages, timeZone?: string): string {
  const zone = timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const time = clock(ms, zone);
  const days = dayNumber(ms, zone) - dayNumber(now, zone);
  const f = t.schedule.flow;
  if (days === 0) return f.today(time);
  if (days === 1) return f.tomorrow(time);
  const options: Intl.DateTimeFormatOptions =
    days > 1 && days < 7 ? { weekday: 'short', timeZone: zone } : { month: 'short', day: 'numeric', timeZone: zone };
  let date: string;
  try {
    date = new Intl.DateTimeFormat(lang, options).format(ms);
  } catch {
    date = new Intl.DateTimeFormat(lang, { ...options, timeZone: undefined }).format(ms);
  }
  return lang.startsWith('zh') ? `${date} ${time}` : `${date} at ${time}`;
}

/**
 * The line under the times: when it next runs (from the schedule's real next time), that it waits for
 * something, or that only Run once now and its webhook start it; undefined while the times are not
 * complete (the problem is said instead).
 */
export function nextRunLine(d: ScheduleDraft, now: number, lang: string, t: Messages, saved?: ConversationSchedule): string | undefined {
  const f = t.schedule.flow;
  if (scheduleStepProblems(d, 1, now, t).length) return undefined;
  if (d.kind === 'event') return f.onEvent;
  if (d.kind === 'manual') return f.onDemand;
  const [at] = previewRuns(d, now, saved, 1);
  if (at === undefined) return t.schedule.never;
  return f.next(relativeWhen(at, now, lang, t, shownZone({ repeat: { kind: d.kind }, timeZone: d.timeZone })));
}

/** The summary to confirm: what the team is sent, when, and the next time. */
export function scheduleSummary(
  d: ScheduleDraft,
  now: number,
  lang: string,
  t: Messages,
  saved?: ConversationSchedule,
): { what: string; when: string; next?: string } {
  const line = nextRunLine(d, now, lang, t, saved);
  // The line says "Next: …" on its own; the summary has its own label for it.
  const next =
    d.kind === 'event' || d.kind === 'manual' || line === undefined || line === t.schedule.never
      ? line
      : relativeWhen(previewRuns(d, now, saved, 1)[0]!, now, lang, t, shownZone({ repeat: { kind: d.kind }, timeZone: d.timeZone }));
  return { what: d.text.trim(), when: describeRepeat(repeatOf(d), t, lang), ...(next ? { next } : {}) };
}

/** Whether a kept automation draft has anything the user would miss: typed, attached or gone past the first step. */
export function automationStarted(d: { form: ScheduleDraft; step?: number }): boolean {
  const f = d.form;
  return Boolean(f.text.trim() || f.files.length || f.goal.trim() || flowStep(d.step) > 0);
}

// Teams and templates -------------------------------------------------------

/** A member's role in one line for its row and the summary: its first line, cut short. */
export function roleLine(role: string, max = 60): string {
  const line =
    role
      .split('\n')
      .map((l) => l.trim())
      .find(Boolean) ?? '';
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/** A member moved one place up (-1) or down (+1); the same list when it cannot move. */
export function moveMember<T>(list: readonly T[], index: number, by: -1 | 1): T[] {
  const to = index + by;
  if (index < 0 || index >= list.length || to < 0 || to >= list.length) return [...list];
  const next = [...list];
  [next[index], next[to]] = [next[to]!, next[index]!];
  return next;
}

/**
 * An example team's roles given to the members, in order: only to those with no role yet (what the
 * user wrote stays); members with no role beyond the example's are left out, as a new template's
 * starting members (one on each program) are only a start.
 */
export function applyTeamExample(agents: readonly AgentConfig[], roles: readonly string[]): AgentConfig[] {
  let next = 0;
  const out: AgentConfig[] = [];
  for (const a of agents) {
    if (a.role.trim()) out.push(a);
    else if (next < roles.length) out.push({ ...a, role: roles[next++]! });
  }
  return out;
}

/** The team in one sentence, in the order its members take turns (all at once in parallel mode). */
export function teamSentence(agents: readonly Pick<AgentConfig, 'name' | 'role'>[], mode: Mode, t: Messages): string {
  const f = t.template.flow;
  if (!agents.length) return f.noMembers;
  const parts = agents.map((a) => f.part(a.name, roleLine(a.role)));
  if (mode === 'parallel' && parts.length > 1) return f.together(parts);
  if (mode === 'relay') return f.relay(parts[0]!, parts.slice(1));
  return f.inTurn(parts);
}

// Team checks ----------------------------------------------------------------

/** The editor's fields, as the checks flow changes them. */
export interface ChecksFields {
  paths: string;
  pattern: string;
  commands: CheckCommand[];
  hooks: CheckHook[];
  previewApp: boolean;
}

/** The common rules the first step offers, each a click. */
export const CHECK_EXAMPLES = ['secrets', 'preview', 'tests'] as const;
export type CheckExample = (typeof CHECK_EXAMPLES)[number];
/** What "leave secrets alone" protects: the usual places keys and passwords are kept. */
export const SECRET_PATHS = ['.env', '*.pem', '*.key', 'secrets/'];
/** What "run the tests" runs, to change under Detailed settings. */
export const TEST_COMMAND = 'npm test';

const lines = (text: string) =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

/** Whether a common rule is in the fields already (its pill is then not offered). */
export function hasCheckExample(f: ChecksFields, example: CheckExample): boolean {
  if (example === 'preview') return f.previewApp;
  if (example === 'tests') return f.commands.some((c) => c.run.trim() === TEST_COMMAND);
  const have = lines(f.paths);
  return SECRET_PATHS.every((p) => have.includes(p));
}

/** A common rule added to the fields (the paths it protects after those there, a command with a new id). */
export function addCheckExample(f: ChecksFields, example: CheckExample, newId: () => string): ChecksFields {
  if (hasCheckExample(f, example)) return f;
  if (example === 'preview') return { ...f, previewApp: true };
  if (example === 'tests') {
    if (f.commands.length >= CHECK_LIMITS.commands) return f;
    return { ...f, commands: [...f.commands, { id: newId(), run: TEST_COMMAND }] };
  }
  const have = lines(f.paths);
  return { ...f, paths: [...have, ...SECRET_PATHS.filter((p) => !have.includes(p))].join('\n') };
}

/** One rule of the list as a sentence, and what removing it takes out. */
export type CheckSentence = { key: string; text: string; remove: 'paths' | 'pattern' | 'preview' | { command: string } | { hook: string } };

/** The list's rules as sentences ("After each answer, check that …"), in the editor's order; rows without a command line left out. */
export function checkSentences(list: CheckList | undefined, t: Messages): CheckSentence[] {
  const f = t.checks.flow;
  const out: CheckSentence[] = [];
  const paths = list?.protectedPaths ?? [];
  if (paths.length) out.push({ key: 'paths', text: f.paths(paths.join(t.common.listSeparator)), remove: 'paths' });
  if (list?.commitPattern?.trim()) out.push({ key: 'pattern', text: f.commit, remove: 'pattern' });
  for (const c of list?.commands ?? [])
    if (c.run.trim()) out.push({ key: `command:${c.id}`, text: f.command(c.run.trim()), remove: { command: c.id } });
  if (list?.previewApp) out.push({ key: 'preview', text: f.preview, remove: 'preview' });
  for (const h of list?.hooks ?? [])
    if (h.run.trim())
      out.push({
        key: `hook:${h.id}`,
        text: (h.when === 'after' ? f.hookAfter : f.hookBefore)(f.hookTools[h.tools], h.run.trim()),
        remove: { hook: h.id },
      });
  return out;
}

/** The fields with one rule taken out. */
export function removeCheckRule(f: ChecksFields, remove: CheckSentence['remove']): ChecksFields {
  if (remove === 'paths') return { ...f, paths: '' };
  if (remove === 'pattern') return { ...f, pattern: '' };
  if (remove === 'preview') return { ...f, previewApp: false };
  if ('command' in remove) return { ...f, commands: f.commands.filter((c) => c.id !== remove.command) };
  return { ...f, hooks: f.hooks.filter((h) => h.id !== remove.hook) };
}

/**
 * Whether what fails goes back to the member who just answered (`autoFix`) as the flow opens: as the
 * list says once it has rules, and so by default for a list that has none yet.
 */
export function retryAtStart(list: CheckList | undefined): boolean {
  const rules =
    (list?.protectedPaths?.length ?? 0) +
    (list?.commitPattern ? 1 : 0) +
    (list?.commands?.length ?? 0) +
    (list?.hooks?.length ?? 0) +
    (list?.previewApp ? 1 : 0);
  return rules > 0 ? Boolean(list?.autoFix) : true;
}

// Drafts kept while the user is away ------------------------------------------

/**
 * A small store for a draft that outlives the editor showing it (a template's, while its dialog is
 * closed and New chat or New automation is left), for the page's lifetime: what `useSyncExternalStore`
 * reads.
 */
export function draftStore<T>() {
  let value: T | undefined;
  const listeners = new Set<() => void>();
  const tell = () => listeners.forEach((l) => l());
  return {
    get: () => value,
    set: (next: T | undefined) => {
      value = next;
      tell();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/** A template's editor left with changes: kept until it is saved or discarded, and offered again by the template library. */
export interface TemplateFlowDraft {
  /** The template it edits (its id), or `new`. */
  key: string;
  preset?: TeamPreset;
  name: string;
  description: string;
  team: Team;
  moved: string[];
  step: FlowStep;
  /** The template as it opened (`templateKey()`): what tells a change. */
  opened: string;
}

/** The one template draft kept (a second one asks to discard the first). */
export const templateDrafts = draftStore<TemplateFlowDraft>();
