import type { ChatMessage, SkillInvocation, SkillRequest } from './types';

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
