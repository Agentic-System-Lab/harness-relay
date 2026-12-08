import {
  LEAD_SKILL_AGENT_ID,
  type AgentConfig,
  type ChatMessage,
  type PlanSkill,
  type SkillInvocation,
  type SkillRequest,
  type SkillUse,
} from './types';

/*
 * A skill picked with `/` in the text of a message, for the message box and the server alike: where `/name`
 * stands as typed, taking it out, and the skill a sent message carries. Pure.
 */

/** Where `/name` stands in the text as typed (at its start or after a space, ending at a space or its end), or -1. */
function skillAt(text: string, name: string): number {
  let at = text.indexOf(`/${name}`);
  while (at >= 0) {
    const before = text[at - 1];
    const after = text[at + name.length + 1];
    if ((before === undefined || /\s/.test(before)) && (after === undefined || /\s/.test(after))) return at;
    at = text.indexOf(`/${name}`, at + 1);
  }
  return -1;
}

/** Whether `/name` still stands in the text as typed (at its start or after a space, ending at a space or its end). */
export const skillTyped = (text: string, name: string): boolean => skillAt(text, name) >= 0;

/**
 * The text without the first `/name` that stands as typed, and the space after it (or, at the end, the one
 * before it); any other text, a path that starts with the same letters included, stays as it is.
 */
export function withoutSkill(text: string, name: string): string {
  const at = skillAt(text, name);
  if (at < 0) return text;
  const end = at + name.length + 1;
  if (/\s/.test(text[end] ?? '')) return text.slice(0, at) + text.slice(end + 1);
  return text.slice(0, at > 0 && /\s/.test(text[at - 1]!) ? at - 1 : at) + text.slice(end);
}

/** The skill a message was sent with, if any. */
export const skillOf = (message?: ChatMessage): SkillInvocation | undefined => message?.parts.find((p) => p.type === 'text')?.skill;

/** A sent message's skill, asked for again (an edit, a retry), for the same member. */
export const skillRequestOf = (skill: SkillInvocation): SkillRequest => ({
  name: skill.name,
  source: skill.source,
  agentId: skill.agentId,
});

/** The skills a message was sent with when it had several (`MessagePart.skills`), if any. */
export const skillsOf = (message?: ChatMessage): SkillUse[] | undefined => message?.parts.find((p) => p.type === 'text')?.skills;

/**
 * Who uses each of a message's several skills (`SkillUse`), now that the team is known: the member the lead
 * member's design named for it (`plan`, by name), else the member it had while that one is still in the team,
 * else the team's first member on its CLI. A skill no member is on its CLI for is `unused`. Pure.
 */
export function assignSkills(
  uses: readonly SkillUse[],
  agents: readonly Pick<AgentConfig, 'id' | 'name' | 'provider'>[],
  plan?: readonly PlanSkill[],
): SkillUse[] {
  return uses.map((u) => {
    // Built-in skills always stay on the configured lead member, never reassigned to a team member or marked unused.
    if (u.source === 'builtin' && u.agentId === LEAD_SKILL_AGENT_ID) {
      const { unused: _unused, ...rest } = u;
      return rest;
    }
    const on = agents.filter((a) => a.provider === u.provider);
    const named = plan?.find((p) => p.name === u.name)?.member;
    const member = (named !== undefined ? on.find((a) => a.name === named) : undefined) ?? on.find((a) => a.id === u.agentId) ?? on[0];
    const { agentId: _id, agentName: _name, unused: _unused, ...rest } = u;
    return member ? { ...rest, agentId: member.id, agentName: member.name } : { ...rest, unused: true as const };
  });
}

/** Whether every skill in the list runs directly on the configured lead member (needs no team). */
export const leadOnlySkills = (skills?: readonly Pick<SkillUse, 'agentId'>[]): boolean =>
  Boolean(skills?.length) && skills!.every((u) => u.agentId === LEAD_SKILL_AGENT_ID);

/**
 * Whether saving an automation with `after` (its skills) has the lead member design the team for them: several, one
 * of them not among those it was saved with (`before`), so that an edit of its times or message designs nothing
 * again, nor a skill taken out (its members keep the others). Pure: `schedule_save_designs`.
 */
export function scheduleSkillsDesign(
  before: readonly Pick<SkillUse, 'name'>[] | undefined,
  after: readonly Pick<SkillUse, 'name'>[] | undefined,
): boolean {
  if (!after || after.length < 2) return false;
  const was = new Set((before ?? []).map((u) => u.name));
  return after.some((u) => !was.has(u.name));
}

/** The skills still typed in an edited text (`skillTyped()`), in their order. */
export const typedSkills = <T extends { name: string }>(text: string, skills: readonly T[]): T[] =>
  skills.filter((s) => skillTyped(text, s.name));
