import {
  DOCTOR_SKILL,
  LEAD_SKILL_AGENT_ID,
  SKILL_MENU_LIMITS,
  type NativeSetup,
  type Provider,
  type SkillMenuGroup,
  type SkillOption,
} from '../shared/types';

/*
 * The message box's `/` menu (`Orchestrator.skillMenu()`): for each agent the message can be for, the skills
 * it can use, in the order the menu lists them: Harness Relay's own (the doctor, for the lead member only)
 * first, then the tool library's as the agent gets them (`ToolLibrary.forAgent()`), then the ones its CLI
 * loads by itself as Harness Relay's runs leave them (what the CLI last said, `NativeSetupService.recent()`).
 * A name taken by one before it is not listed again, so that `/name` names one skill. Pure.
 */

/** A skill's words for the menu: on one line, cut to the menu's limit. */
function option(name: string, description: string, source: SkillOption['source']): SkillOption {
  return {
    name: name.trim().slice(0, SKILL_MENU_LIMITS.name),
    description: description.replace(/\s+/g, ' ').trim().slice(0, SKILL_MENU_LIMITS.description),
    source,
  };
}

/**
 * The skills a CLI loads by itself, as Harness Relay's runs leave them: none when its runs leave out its skills
 * as a whole, else the ones the CLI loads that are neither turned off by itself nor left out one by one.
 */
export function cliSkillOptions(setup: Pick<NativeSetup, 'skills' | 'nativeOff'> | undefined): SkillOption[] {
  if (!setup || setup.nativeOff.includes('skills')) return [];
  return setup.skills.filter((s) => s.name.trim() && !s.leftOut && s.enabled !== false).map((s) => option(s.name, s.description, 'cli'));
}

/** One agent's group of the menu. */
export function skillGroup(o: {
  agentId?: string;
  provider: Provider;
  name: string;
  /** The built-in doctor's description, in the request's language (only for the lead member). */
  doctor?: string;
  library: readonly { name: string; description: string }[];
  cli: readonly SkillOption[];
  unknown?: 'late' | 'failed';
  lead?: true;
}): SkillMenuGroup {
  const taken = new Set<string>();
  const skills: SkillOption[] = [];
  if (o.doctor) {
    taken.add(DOCTOR_SKILL);
    skills.push(option(DOCTOR_SKILL, o.doctor, 'builtin'));
  }
  for (const s of [
    ...o.library.map((l) => option(l.name, l.description, 'library')),
    ...o.cli.map((c) => option(c.name, c.description, 'cli')),
  ]) {
    const key = s.name.toLowerCase();
    if (!s.name || taken.has(key) || skills.length >= SKILL_MENU_LIMITS.perAgent) continue;
    taken.add(key);
    skills.push(s);
  }
  return {
    ...(o.agentId ? { agentId: o.agentId } : {}),
    provider: o.provider,
    name: o.name,
    skills,
    ...(o.unknown ? { unknown: o.unknown } : {}),
    ...(o.lead ? { lead: true } : {}),
  };
}

/** The configured lead member's built-in skill group, in a chat that has a team. */
export function leadSkillGroup(provider: Provider, name: string, doctor: string): SkillMenuGroup {
  return skillGroup({ agentId: LEAD_SKILL_AGENT_ID, provider, name, doctor, library: [], cli: [], lead: true });
}

/** Whether `name` is the built-in doctor (as the menu names it, whatever its case). */
export const isDoctor = (name: string): boolean => name.toLowerCase() === DOCTOR_SKILL;
