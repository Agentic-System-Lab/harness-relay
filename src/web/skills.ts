import {
  PROVIDER_LABEL,
  SKILL_MENU_LIMITS,
  type Provider,
  type SkillMenu,
  type SkillMenuGroup,
  type SkillOption,
  type SkillRequest,
  type SkillSource,
  type SkillUse,
} from '../shared/types';
import { skillTyped, withoutSkill } from '../shared/skills';

export { skillTyped, withoutSkill };

/*
 * The message box's `/` menu, without React: where a `/` the user types starts a skill's name, which agents'
 * skills it lists (the ones the message is for), in which order (Harness Relay's built-in doctor first, then the
 * tool library's, then each CLI's own), each with its description cut to the menu's length; and what the box
 * sends once one is picked. The server checks the pick again (`Orchestrator.resolveSkill()`).
 */

/**
 * A `/` that starts the message, or follows only the @mentions and the skills it starts with (`@Bob /`,
 * `/review /`), and the name typed after it, up to the caret. Anywhere else (`ls /`, `see /usr`) a `/` is text:
 * the menu does not open, and Enter sends.
 */
const SLASH = /^((?:\s*(?:@[\p{L}\p{N}_-]+|\/[\p{L}\p{N}_:.-]+)(?=\s))*\s*)\/([\p{L}\p{N}_:.-]*)$/u;

/** The `/` being typed before the caret: where it is and what follows it, or undefined. */
export function slashToken(beforeCaret: string): { start: number; query: string } | undefined {
  const m = SLASH.exec(beforeCaret);
  if (!m) return undefined;
  return { start: m[1]!.length, query: m[2]! };
}

/** What ends a part of a skill's name: the menu finds a name by its parts, and wraps a long one after them. */
const PART_END = /[-_:.]/;

/**
 * Where `query` starts a part of `name` (its start, or after a `-`, `_`, `:` or `.`), ignoring case: 0 for its
 * start, else the part's place; -1 when it starts none (`doc` finds harness-relay-doctor, `tor` does not).
 */
export function skillMatch(name: string, query: string): number {
  const n = name.toLowerCase();
  const q = query.toLowerCase();
  if (n.startsWith(q)) return 0;
  for (let i = 1; i < n.length; i++) if (PART_END.test(n[i - 1]!) && n.startsWith(q, i)) return i;
  return -1;
}

/**
 * A skill's name in its parts, each with the `-`, `_`, `:` or `.` that ends it (`pdf_tools:merge` is `pdf_`,
 * `tools:`, `merge`): the menu lets a name too long for its row wrap between them first, and only within a part
 * when one is still too long. Joined, they are the name.
 */
export function nameParts(name: string): string[] {
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < name.length; i++) {
    if (!PART_END.test(name[i]!)) continue;
    parts.push(name.slice(start, i + 1));
    start = i + 1;
  }
  if (start < name.length) parts.push(name.slice(start));
  return parts;
}

/**
 * Whether a skill can be picked, and sent, now: a skill goes to one member at once, so not while the team
 * replies, a command runs, the chat is locked or held, the lead agent reviews, a member waits for the user's
 * answer, or messages wait in the queue (the server refuses it then: `skillMayStart()`).
 */
export function skillsAllowed(s: {
  running: boolean;
  commandRunning: boolean;
  locked: boolean;
  held: boolean;
  reviewing: boolean;
  waitingAnswer: boolean;
  queued: boolean;
}): boolean {
  return !s.running && !s.commandRunning && !s.locked && !s.held && !s.reviewing && !s.waitingAnswer && !s.queued;
}

/** One row of the menu: a skill of one agent. */
export interface SkillRow {
  key: string;
  skill: SkillOption;
  group: SkillMenuGroup;
  /** Its description as the menu shows it: on one line, cut with "…" past `SKILL_MENU_LIMITS.menuDescription`. */
  description: string;
}

const SOURCE_ORDER: Record<SkillSource, number> = { builtin: 0, library: 1, cli: 2 };

/** `text` cut to `max` characters (not halving one), with "…" when it was longer. */
export function truncate(text: string, max: number = SKILL_MENU_LIMITS.menuDescription): string {
  const chars = Array.from(text.replace(/\s+/g, ' ').trim());
  return chars.length > max
    ? `${chars
        .slice(0, Math.max(1, max - 1))
        .join('')
        .trimEnd()}…`
    : chars.join('');
}

/**
 * The groups a message is for: the members it @mentions (their skills alone), else the member a follow-up goes
 * to alongside the lead member's built-in group, else all of them. (A chat with no team has no member to name:
 * all of its CLIs.)
 */
export function targetGroups(groups: readonly SkillMenuGroup[], mentioned: readonly string[], routed?: string): SkillMenuGroup[] {
  if (mentioned.length) {
    const picked = groups.filter((g) => g.agentId && !g.lead && mentioned.includes(g.agentId));
    return picked.length ? picked : [...groups];
  }
  if (routed) {
    const picked = groups.filter((g) => g.lead || (g.agentId && g.agentId === routed));
    return picked.length ? picked : [...groups];
  }
  return [...groups];
}

/**
 * The menu's rows for `query`: the skills a part of whose name starts with it (`skillMatch()`), but those already
 * `picked`, the built-in ones first, then the tool library's, then the CLIs' own; within each, names that start
 * with it first, then the groups' order.
 */
export function skillRows(groups: readonly SkillMenuGroup[], query: string, picked: readonly { name: string }[] = []): SkillRow[] {
  const rows: (SkillRow & { order: number[] })[] = [];
  groups.forEach((group, g) =>
    group.skills.forEach((skill, i) => {
      const at = skillMatch(skill.name, query);
      // A name already picked is not offered again: a message has each skill once.
      if (at < 0 || picked.some((p) => p.name === skill.name)) return;
      rows.push({
        key: `${group.agentId ?? group.provider}\0${skill.source}\0${skill.name}`,
        skill,
        group,
        description: truncate(skill.description),
        order: [SOURCE_ORDER[skill.source], at === 0 ? 0 : 1, g, i],
      });
    }),
  );
  rows.sort((a, b) => {
    for (let k = 0; k < a.order.length; k++) if (a.order[k] !== b.order[k]) return a.order[k]! - b.order[k]!;
    return 0;
  });
  return rows.map(({ order: _order, ...row }) => row);
}

/** The text once a row is picked: the `/…` being typed replaced by `/name `, and where the caret goes. */
export function insertSkill(text: string, caret: number, name: string): { text: string; caret: number } {
  const token = slashToken(text.slice(0, caret));
  const start = token ? token.start : caret;
  const before = `${text.slice(0, start)}/${name} `;
  const after = text.slice(caret).replace(/^[\p{L}\p{N}_:.-]*\s?/u, '');
  return { text: before + after, caret: before.length };
}

/**
 * A skill picked in a box: what is sent for it (a member's id, or in a chat not made yet or with no team its CLI)
 * and whose it is, as the line below the box names it. Plain data, kept with a form's draft.
 */
export interface SkillPick {
  name: string;
  source: SkillSource;
  provider: Provider;
  agentId?: string;
  /** The member's name, or the CLI's. */
  who: string;
}

/** The pick a menu's row makes. */
export const pickOf = ({ skill, group }: Pick<SkillRow, 'skill' | 'group'>): SkillPick => ({
  name: skill.name,
  source: skill.source,
  provider: group.provider,
  ...(group.agentId ? { agentId: group.agentId } : {}),
  who: group.name,
});

/** The pick a saved automation's skill is, in its form (whose member it was given, else its CLI). */
export const pickOfUse = (u: SkillUse): SkillPick => ({
  name: u.name,
  source: u.source,
  provider: u.provider,
  ...(u.agentId ? { agentId: u.agentId } : {}),
  who: u.agentName ?? PROVIDER_LABEL[u.provider],
});

/** What a box sends for a pick: the member's id, or in a chat not made yet or with no team the CLI. */
export const skillRequest = (pick: SkillPick): SkillRequest => ({
  name: pick.name,
  source: pick.source,
  ...(pick.agentId ? { agentId: pick.agentId } : { provider: pick.provider }),
});

/** The picks whose `/name` still stands in the text as typed, in their order. */
export const typedPicks = (text: string, picks: readonly SkillPick[]): SkillPick[] => picks.filter((p) => skillTyped(text, p.name));

/** What a box sends for the picks still typed in its text, or undefined for none. */
export function skillRequests(text: string, picks: readonly SkillPick[]): SkillRequest[] | undefined {
  const typed = typedPicks(text, picks);
  return typed.length ? typed.map(skillRequest) : undefined;
}

/** The text without every picked `/name` (Cancel on the line below the box). */
export const withoutPicks = (text: string, picks: readonly SkillPick[]): string => picks.reduce((t, p) => withoutSkill(t, p.name), text);

/** A pick added (a skill of the same name replaced: a message has each name once), at most `perMessage`. */
export function addPick(picks: readonly SkillPick[], pick: SkillPick): SkillPick[] {
  const rest = picks.filter((p) => p.name !== pick.name);
  return rest.length < SKILL_MENU_LIMITS.perMessage ? [...rest, pick] : [...rest];
}

/**
 * Where a message with these picks goes, as the line below the box says it: one skill straight to its member,
 * with no team designed; several to the team the lead member designs for them (`design`: a message in any chat,
 * or a chat not made yet), or to the chat's team, each with the member it is for (an existing chat's automation, which keeps its team).
 */
export type SkillRoute =
  { kind: 'one'; skill: string; who: string } | { kind: 'design'; skills: string } | { kind: 'members'; skills: string; who: string[] };

export function skillRoute(picks: readonly SkillPick[], design: boolean, separator = ', '): SkillRoute | undefined {
  if (!picks.length) return undefined;
  if (picks.length === 1) return { kind: 'one', skill: picks[0]!.name, who: picks[0]!.who };
  const skills = picks.map((p) => `/${p.name}`).join(separator);
  return design ? { kind: 'design', skills } : { kind: 'members', skills, who: [...new Set(picks.map((p) => p.who))] };
}

/** Whether the menu has no skill at all to show (none of the groups has any). */
export const emptyMenu = (menu: SkillMenu | undefined): boolean => !menu?.groups.some((g) => g.skills.length);
