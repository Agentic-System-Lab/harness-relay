/*
 * Private projects in the page (docs/architecture.md, "Private projects"): the team a private project's New task
 * starts with, what keeps a member from working there, and what keeps this Harness Relay from running a private
 * project's turns now. The server decides all of it again (`src/server/privacy/`); these only say it first.
 */
import { PRIVATE_LEVELS, privateMemberProblem } from '../shared/privacy';
import {
  OPEN_PROVIDERS,
  PROVIDERS,
  cwdSettings,
  permissionLevel,
  type AgentConfig,
  type CheckList,
  type ConversationSettings,
  type PermissionLevel,
  type PrivacyReadiness,
  type PrivateMemberProblem,
  type Provider,
} from '../shared/types';
import { startingChecks } from './checks';
import type { Team } from './components/TeamEditor';

/** The permission levels a private project's chat may have, in the picker's order. */
export const privateLevels = (levels: readonly PermissionLevel[]): PermissionLevel[] => levels.filter((l) => PRIVATE_LEVELS.includes(l));

/**
 * A private project's new chat: a team the user picks (no lead member designs it), in the project's folder, with
 * Edit that asks before each command (never Approve for me, whose lead member would read the requests), lead
 * review off, and Settings' default team checks.
 */
export function privateTeam(cwds: string[], checksDefault?: CheckList): Team {
  const checks = startingChecks(checksDefault);
  return {
    agents: [],
    settings: {
      mode: 'roundtable',
      rounds: 1,
      maxHops: 8,
      permission: 'edit',
      ...cwdSettings(cwds),
      ...(checks ? { checks } : {}),
    },
  };
}

/**
 * Why a member cannot work in a private project's chat (`privateMemberProblem()`), with `local` the ids of the model
 * connections on this computer (`GET /api/privacy`): one of another connection reads as a model it cannot use.
 */
export function memberProblem(
  agent: Pick<AgentConfig, 'provider' | 'model'>,
  local: readonly string[],
  settings: Pick<ConversationSettings, 'permission' | 'approvals'>,
): PrivateMemberProblem | undefined {
  return privateMemberProblem(
    agent,
    local.map((id) => ({ id, baseUrl: 'http://127.0.0.1' })),
    permissionLevel(settings),
  );
}

/** What keeps this Harness Relay from running a private project's turns now, each by its kind, in the page's order. */
export type ReadinessProblem = 'remote' | 'tailscale' | 'envKeys' | 'platform';

export function readinessProblems(r: PrivacyReadiness | null | undefined): ReadinessProblem[] {
  if (!r || r.ready) return [];
  const out: ReadinessProblem[] = [];
  if (r.remote) out.push('remote');
  if (r.tailscale) out.push('tailscale');
  if (r.envKeys?.length) out.push('envKeys');
  if (r.platform) out.push('platform');
  return out;
}

/** The CLIs a team's Add member lists offer: in a private project's chat, the open agents alone. */
export const addableProviders = (privateChat: boolean): readonly Provider[] => (privateChat ? OPEN_PROVIDERS : PROVIDERS);

/**
 * The model a new member of a private project's chat starts on: the first of its CLI's that one of the model
 * connections on this computer serves, as `memberProblem()` judges it; none when there is none.
 */
export function privateModel(
  provider: Provider,
  models: readonly { id: string }[] | undefined,
  local: readonly string[],
): string | undefined {
  return models?.find((m) => !memberProblem({ provider, model: m.id }, local, { permission: 'edit' }))?.id;
}

/**
 * The model a member of a private project's chat runs on, as it is added or moved to another CLI: its own where a
 * connection on this computer serves it, else the first of its CLI's that one does (`privateModel()`), else its own.
 */
export function keepLocalModel(
  provider: Provider,
  model: string | undefined,
  models: readonly { id: string }[] | undefined,
  local: readonly string[],
): string | undefined {
  if (model && !memberProblem({ provider, model }, local, { permission: 'edit' })) return model;
  return privateModel(provider, models, local) ?? model;
}

const M2_BRIDGE_PARAM = 'm2-bridge';
const M2_BRIDGE_MAX_CHARS = 32_768;

/** Encodes a deterministic-check-approved M2 public question into a URL hash query (`#/new?m2-bridge=...`). */
export function encodeM2BridgeQuestion(question: string): string {
  const trimmed = question.trim().slice(0, M2_BRIDGE_MAX_CHARS);
  return `#/new?${M2_BRIDGE_PARAM}=${encodeURIComponent(trimmed)}`;
}

/** Decodes `#/new?m2-bridge=...` from `window.location.hash`, returning null when absent or malformed. */
export function decodeM2BridgeHash(hash: string): string | null {
  const qIdx = hash.indexOf('?');
  if (qIdx < 0) return null;
  try {
    const params = new URLSearchParams(hash.slice(qIdx + 1));
    const val = params.get(M2_BRIDGE_PARAM);
    if (!val) return null;
    const trimmed = val.trim();
    return trimmed ? trimmed.slice(0, M2_BRIDGE_MAX_CHARS) : null;
  } catch {
    return null;
  }
}

/**
 * Wraps an untrusted cloud reply for one-way M2 bring-back into a local private chat (`L0-untrusted`).
 * Neutralizes any nested closing fence tag so untrusted cloud text cannot break out of the data frame.
 */
export function formatL0BringBack(replyText: string, sourceTitle?: string): string {
  const safeBody = replyText.replace(/<\/cloud-reference>/gi, '<\\/cloud-reference>').trim();
  const safeTitle = sourceTitle?.replace(/["\r\n<>]/g, ' ').trim();
  const titleAttr = safeTitle ? ` from="${safeTitle.slice(0, 80)}"` : '';
  return `<cloud-reference trust="L0-untrusted" source="cloud-bridge"${titleAttr}>\n${safeBody}\n</cloud-reference>\n\n`;
}
