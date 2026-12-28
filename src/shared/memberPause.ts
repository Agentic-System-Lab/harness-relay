/**
 * Shared rules for pausing an added member (`Provider`: built-in sign-in CLI, open-source agent, or
 * custom ACP harness) without signing it out or deleting its configuration.
 *
 * Formally modeled in `bend/member_pause.bend` and cross-checked in `test/bend-verify.test.ts`.
 */

import type { AgentConfig, Provider } from './types';

export interface MemberDispatchInput {
  installed: boolean;
  tooOld: boolean;
  usable: boolean;
  paused: boolean;
}

/**
 * Whether a member can be dispatched into a new team (auto-team planner, templates, blank teams,
 * first-lead adoption, draft availability, or manual team assignment).
 */
export function memberCanJoinNewTeam(input: MemberDispatchInput): boolean {
  return input.installed && !input.tooOld && input.usable && !input.paused;
}

/**
 * Whether a member can take a turn in an existing team discussion (roundtable, parallel, relay,
 * mentions, handoffs, retries, side follow-ups, make-up turns, or lead operations).
 */
export function memberCanSpeak(paused: boolean): boolean {
  return !paused;
}

/**
 * Whether a configured lead member may execute a lead operation (team design, review, approval
 * review, drafts, grouping, memory, suggestions, or built-in lead skills).
 */
export function leadCanRun(input: { available: boolean; paused: boolean }): boolean {
  return input.available && !input.paused;
}

/**
 * Whether assigning a member to `provider` is permitted:
 * - Always allowed when the provider is not paused.
 * - For an existing conversation (`alreadyOnSameProvider: true`), keeping an existing member on its
 *   current paused provider is allowed so unrelated team settings can still be edited (the member
 *   remains paused from speaking). Newly adding or switching a member onto a paused provider is refused.
 */
export function memberCanBeAssigned(input: { paused: boolean; alreadyOnSameProvider: boolean }): boolean {
  return !input.paused || input.alreadyOnSameProvider;
}

/**
 * Whether a member stays listed in Settings → Members → Available members (and keeps its card visible)
 * so the user can always see paused members and resume them without expanding "Add a member".
 */
export function memberStaysInOverview(input: { ready: boolean; paused: boolean }): boolean {
  return input.ready || input.paused;
}

/** Status bucket shown in Settings → Members → Available members and Sidebar footer. */
export type MemberOverviewState = 'ready' | 'paused' | 'not_ready';

export function memberOverviewState(input: MemberDispatchInput): MemberOverviewState {
  if (input.paused) return 'paused';
  if (input.installed && !input.tooOld && input.usable) return 'ready';
  return 'not_ready';
}

/**
 * Finds the first paused provider among `next` that is NOT already held by the same agent id in
 * `existing` (for existing conversation edits) or among all agents in `next` (for new conversations).
 */
export function firstDisallowedPausedProvider(
  next: readonly Pick<AgentConfig, 'id' | 'provider'>[],
  isPaused: (p: Provider) => boolean,
  existing?: readonly Pick<AgentConfig, 'id' | 'provider'>[],
): Provider | undefined {
  for (const agent of next) {
    const alreadyOnSameProvider = Boolean(existing?.some((e) => e.id === agent.id && e.provider === agent.provider));
    if (!memberCanBeAssigned({ paused: isPaused(agent.provider), alreadyOnSameProvider })) {
      return agent.provider;
    }
  }
  return undefined;
}

/** Filters an agent list to only active (non-paused) members who can speak. */
export function activeSpeakers<T extends Pick<AgentConfig, 'provider'>>(agents: readonly T[], isPaused: (p: Provider) => boolean): T[] {
  return agents.filter((a) => memberCanSpeak(isPaused(a.provider)));
}
