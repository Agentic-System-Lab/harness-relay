import {
  SKILL_MENU_LIMITS,
  type SkillMenu,
  type SkillMenuGroup,
  type SkillOption,
  type SkillRequest,
  type SkillSource,
} from '../shared/types';

export { skillTyped, withoutSkill } from '../shared/skills';

/*
 * The message box's `/` menu, without React: where a `/` the user types starts a skill's name, which agents'
 * skills it lists (the ones the message is for), in which order (Harness Relay's built-in doctor first, then the
 * tool library's, then each CLI's own), each with its description cut to the menu's length; and what the box
 * sends once one is picked. The server checks the pick again (`Orchestrator.resolveSkill()`).
 */

/**
 * A `/` that starts the message, or follows only the @mentions it starts with (`@Bob /`), and the name typed
 * after it, up to the caret. Anywhere else (`ls /`, `see /usr`) a `/` is text: the menu does not open, and
 * Enter sends.
 */
const SLASH = /^((?:\s*@[\p{L}\p{N}_-]+(?=\s))*\s*)\/([\p{L}\p{N}_:.-]*)$/u;

/** The `/` being typed before the caret: where it is and what follows it, or undefined. */
export function slashToken(beforeCaret: string): { start: number; query: string } | undefined {
  const m = SLASH.exec(beforeCaret);
  if (!m) return undefined;
  return { start: m[1]!.length, query: m[2]! };
}

/**
 * Where `query` starts a part of `name` (its start, or after a `-`, `_`, `:` or `.`), ignoring case: 0 for its
 * start, else the part's place; -1 when it starts none (`doc` finds harness-relay-doctor, `tor` does not).
 */
export function skillMatch(name: string, query: string): number {
  const n = name.toLowerCase();
  const q = query.toLowerCase();
  if (n.startsWith(q)) return 0;
  for (let i = 1; i < n.length; i++) if (/[-_:.]/.test(n[i - 1]!) && n.startsWith(q, i)) return i;
  return -1;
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
 * The groups a message is for: the members it @mentions, else the member a follow-up goes to, else all of them.
 * (A chat with no team has no member to name: all of its CLIs.)
 */
export function targetGroups(groups: readonly SkillMenuGroup[], mentioned: readonly string[], routed?: string): SkillMenuGroup[] {
  const ids = mentioned.length ? mentioned : routed ? [routed] : [];
  if (!ids.length) return [...groups];
  const picked = groups.filter((g) => g.agentId && ids.includes(g.agentId));
  return picked.length ? picked : [...groups];
}

/**
 * The menu's rows for `query`: the skills a part of whose name starts with it (`skillMatch()`), the built-in ones
 * first, then the tool library's, then the CLIs' own; within each, names that start with it first, then the
 * groups' order.
 */
export function skillRows(groups: readonly SkillMenuGroup[], query: string): SkillRow[] {
  const rows: (SkillRow & { order: number[] })[] = [];
  groups.forEach((group, g) =>
    group.skills.forEach((skill, i) => {
      const at = skillMatch(skill.name, query);
      if (at < 0) return;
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

/** What the box sends for a picked row: the member's id, or in a chat with no team the CLI. */
export function skillRequest(row: Pick<SkillRow, 'skill' | 'group'>): SkillRequest {
  const { skill, group } = row;
  return {
    name: skill.name,
    source: skill.source,
    ...(group.agentId ? { agentId: group.agentId } : { provider: group.provider }),
  };
}

/** Whether the menu has no skill at all to show (none of the groups has any). */
export const emptyMenu = (menu: SkillMenu | undefined): boolean => !menu?.groups.some((g) => g.skills.length);
