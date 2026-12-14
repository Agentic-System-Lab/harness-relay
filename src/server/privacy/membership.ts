/*
 * Who may work in a private project's chat, and whether this Harness Relay may run one now (docs/architecture.md,
 * "Private projects"). Checked when a chat is made or its team changed, and again before each member's turn, so
 * that a member a later change disqualified (its model connection moved elsewhere, a key put in the server's
 * environment) is refused rather than run.
 */
import { MODEL_KEY_VARS } from '../agentEnv';
import { t } from '../i18n';
import { isLoopbackUrl, privateLevelAllowed, privateMemberProblem, type PrivateEndpoint } from '../../shared/privacy';
import { PROVIDER_LABEL, type PermissionLevel, type PrivacyMode, type PrivacyReadiness, type Provider } from '../../shared/types';
import { PrivacyRefusal } from './channels';

/** What readiness is read from: the server's own environment, where it listens, and the system. */
export interface ReadinessInputs {
  env: NodeJS.ProcessEnv;
  /** The address the server listens on. */
  host: string;
  /** Other hosts it answers (`RELAY_ALLOWED_HOSTS`): reached from another computer. */
  allowedHosts: readonly string[];
  /** Shared over Tailscale (`tailscale serve`) now. */
  tailscale: boolean;
  platform: NodeJS.Platform;
}

/** Whether a listen address is this computer's own. */
export function loopbackHost(host: string): boolean {
  const h = host.trim().toLowerCase();
  return h === 'localhost' || isLoopbackUrl(`http://${h.includes(':') && !h.startsWith('[') ? `[${h}]` : h}/`);
}

/**
 * What keeps this Harness Relay from running a private project's turns now. A model key in the server's own
 * environment is refused, though no private member is given one: an agent on macOS can read its parent's
 * environment (`kern.procargs2`). Listening beyond this computer, or through Tailscale, would show a private
 * chat to another; Windows has no sandbox that keeps an agent from reading a path (`protectedReads()` is empty).
 */
export function privacyReadiness(i: ReadinessInputs): PrivacyReadiness {
  const envKeys = MODEL_KEY_VARS.filter((k) => Boolean(i.env[k]?.trim()));
  const remote = !loopbackHost(i.host) || i.allowedHosts.length > 0;
  const platform = i.platform === 'win32';
  const ready = !envKeys.length && !remote && !i.tailscale && !platform;
  return {
    ready,
    ...(envKeys.length ? { envKeys } : {}),
    ...(remote ? { remote } : {}),
    ...(i.tailscale ? { tailscale: true } : {}),
    ...(platform ? { platform } : {}),
  };
}

/** Refuses a private chat's turns while this Harness Relay is not ready for them. */
export function assertReady(privacy: PrivacyMode | undefined, readiness: PrivacyReadiness): void {
  if (privacy && !readiness.ready) throw new PrivacyRefusal('not-ready', t().privateNotReady(readiness));
}

/**
 * Refuses a member of a private chat that may not work there (`privateMemberProblem()`): its model as it will run
 * (the member's, else its CLI's default), the user's model connections, and the chat's permission level. Approve for
 * me is the chat's, refused with its settings (`privateLevel()`).
 */
export function assertMember(
  privacy: PrivacyMode | undefined,
  member: { name: string; provider: Provider; model?: string },
  endpoints: readonly PrivateEndpoint[],
  level: PermissionLevel,
): void {
  if (!privacy) return;
  const problem = privateMemberProblem(member, endpoints, level);
  if (problem) throw new PrivacyRefusal('member', t().privateMember(member.name || PROVIDER_LABEL[member.provider], problem));
}

/** Refuses a private chat's settings at a permission level it may not have: full access, or Approve for me. */
export function assertLevel(privacy: PrivacyMode | undefined, level: PermissionLevel): void {
  if (privacy && !privateLevelAllowed(level)) throw new PrivacyRefusal('member', t().privateLevel(level));
}
