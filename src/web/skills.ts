import {
  SKILL_MENU_LIMITS,
  type SkillMenu,
  type SkillMenuGroup,
  type SkillOption,
  type SkillRequest,
  type SkillSource,
} from '../shared/types';

/*
 * The message box's `/` menu, without React: where a `/` the user types starts a skill's name, which agents'
 * skills it lists (the ones the message is for), in which order (Harness Relay's built-in doctor first, then the
 * tool library's, then each CLI's own), each with its description cut to the menu's length; and what the box
 * sends once one is picked. The server checks the pick again (`Orchestrator.resolveSkill()`).
 */

/** A `/` that starts the message, or follows a space, and the name typed after it, up to the caret. */
const SLASH = /(^|\s)\/([\p{L}\p{N}_:.-]*)$/u;

/** The `/` being typed before the caret: where it is and what follows it, or undefined. */
export function slashToken(beforeCaret: string): { start: number; query: string } | undefined {
  const m = SLASH.exec(beforeCaret);
  if (!m) return undefined;
  return { start: m.index + m[1]!.length, query: m[2]! };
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
 * The menu's rows for `query`: the skills whose name holds it (ignoring case), the built-in ones first, then the
 * tool library's, then the CLIs' own; within each, names that start with it first, then the groups' order.
 */
export function skillRows(groups: readonly SkillMenuGroup[], query: string): SkillRow[] {
  const q = query.toLowerCase();
  const rows: (SkillRow & { order: number[] })[] = [];
  groups.forEach((group, g) =>
    group.skills.forEach((skill, i) => {
      const at = skill.name.toLowerCase().indexOf(q);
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

/** Whether `/name` still stands in the text as typed (at its start or after a space, ending at a space or its end). */
export function skillTyped(text: string, name: string): boolean {
  let at = text.indexOf(`/${name}`);
  while (at >= 0) {
    const before = text[at - 1];
    const after = text[at + name.length + 1];
    if ((before === undefined || /\s/.test(before)) && (after === undefined || /\s/.test(after))) return true;
    at = text.indexOf(`/${name}`, at + 1);
  }
  return false;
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
