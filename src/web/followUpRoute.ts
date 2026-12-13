import type { FollowUpSource } from '../shared/followUp';
import { STOP_HELD } from '../shared/types';
import { ApiError } from './api';

/**
 * Whether a message refused as it was sent goes again as an ordinary message, which queues: one following up on the
 * member who answered last by default (not a reply the user picked; never with skills, which are for their members now
 * or not at all), when the team started something meanwhile (an automation, an automatic fix: 409). Never one the user
 * pressed Stop after while it was on its way (`STOP_HELD`): theirs to send again, the box keeping it.
 */
export function sendsAgainPlain(err: unknown, followUp: string | undefined, picked: boolean, skills: boolean): boolean {
  return (
    err instanceof ApiError &&
    err.status === 409 &&
    err.code !== STOP_HELD &&
    followUp !== undefined &&
    followUp !== '' &&
    followUp !== 'team' &&
    !picked &&
    !skills
  );
}

/** Who answers what the message box sends now, shown above it before it is sent. */
export interface FollowUpRoute {
  /** One member answers (following up on their reply), or the team (a new team in an auto-team chat). */
  to: 'member' | 'team';
  /** The member's name, for a member. */
  name?: string;
  /** The member's id (or `LEAD_SKILL_AGENT_ID` for the lead member), for a member. */
  agentId?: string;
  /**
   * What the box sends as the message's `followUp`: the reply a member follows up on, `team`, or nothing
   * when the server decides the same way by itself (the words pointing back to a reply, or the team).
   */
  send?: string;
  /** The member who answered the last question alone: where "Ask … instead" goes back to from the team. */
  back?: { id: string; name: string; agentId?: string };
}

/**
 * The route of a follow-up. The member who answered the last question alone answers the next one by
 * default; the user may pick another reply (its Follow up) or the whole team. With several members in
 * the last answer it is the team, unless the words point back to one of them (`infer`). Nothing while
 * the message @mentions someone (they answer) or there is no finished answer to follow up on.
 */
export function followUpRoute({
  sources,
  choice,
  choiceName,
  choiceAgentId,
  explicitMention,
  asksTeam = false,
  infer,
}: {
  sources: FollowUpSource[];
  /** A reply's id the user picked, or `team`. */
  choice?: string;
  choiceName?: string;
  choiceAgentId?: string;
  explicitMention: boolean;
  /** The words ask the whole team or start a new task (`asksTeam()` in shared/followUp.ts): no member by default. */
  asksTeam?: boolean;
  infer: () => FollowUpSource | undefined;
}): FollowUpRoute | undefined {
  if (explicitMention) return undefined;
  const authors = new Set(sources.map((s) => s.agent.id));
  const alone = authors.size === 1 ? sources.at(-1) : undefined;
  const back = alone ? { id: alone.id, name: alone.agent.name, agentId: alone.agent.id } : undefined;
  if (choice === 'team') return { to: 'team', send: 'team', ...(back ? { back } : {}) };
  if (choice) return { to: 'member', name: choiceName ?? '?', ...(choiceAgentId ? { agentId: choiceAgentId } : {}), send: choice };
  // The words ask the team (or start something new): the team, as the server decides by itself.
  if (alone && asksTeam) return { to: 'team', back };
  if (alone) return { to: 'member', name: alone.agent.name, agentId: alone.agent.id, send: alone.id };
  if (!sources.length) return undefined;
  const inferred = infer();
  return inferred ? { to: 'member', name: inferred.agent.name, agentId: inferred.agent.id } : { to: 'team' };
}

/** How the reminder of the cards waiting for the user shows: in full while the box is idle, else as a count. */
export function decisionReminder(count: number, { focused, draft }: { focused: boolean; draft: boolean }): 'full' | 'count' | undefined {
  if (count <= 0) return undefined;
  return focused || draft ? 'count' : 'full';
}
