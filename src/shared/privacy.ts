/*
 * Private projects' rules that the server and the page share (docs/architecture.md, "Private projects"): who may
 * work in one, and on what. Pure: the server enforces them (`src/server/privacy/`), the page shows them.
 */
import { isApiBackend, isOpenProvider, parseBackendModel, type PermissionLevel, type PrivateMemberProblem, type Provider } from './types';

/**
 * The permission levels a private project's chat may have: never full access, which turns every sandbox off, nor
 * Approve for me, where the lead member reads each request and the user's messages.
 */
export const PRIVATE_LEVELS: readonly PermissionLevel[] = ['read-only', 'edit'];

/**
 * Whether a URL's host is this computer by its address: `localhost`, 127.0.0.0/8 or ::1 (also as an IPv4-mapped
 * IPv6 address). A model server elsewhere, on the local network too, is not: nothing here can tell whether it
 * sends what it is given on (docs/architecture.md, "Private projects"). Never resolved by name, but `localhost`.
 */
export function isLoopbackUrl(url: string): boolean {
  let host: string;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    host = u.hostname.toLowerCase();
  } catch {
    return false;
  }
  if (host === 'localhost') return true;
  // IPv6 in brackets, as the URL keeps it.
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (host === '::1' || host === '0:0:0:0:0:0:0:1') return true;
  const mapped = /^::ffff:(.+)$/.exec(host)?.[1];
  const v4 = mapped ?? host;
  // The URL parser writes an IPv4-mapped address in hex (::ffff:7f00:1).
  const hex = mapped ? /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(mapped) : null;
  if (hex) return parseInt(hex[1]!, 16) >> 8 === 127;
  const octets = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(v4);
  return Boolean(octets && Number(octets[1]) === 127 && octets.slice(1).every((o) => Number(o) <= 255));
}

/** A model connection as the rules read it: its id and address. */
export interface PrivateEndpoint {
  id: string;
  baseUrl: string;
}

/**
 * Why a member cannot work in a private project's chat, or undefined when it can: an open agent (whose runs
 * Harness Relay's own sandbox keeps to its model's host) on a model of one of the user's model connections on this
 * computer, in a chat below full access. Claude Code, Codex and the other CLIs reach their models by themselves,
 * outside any sandbox Harness Relay starts them in, also when pointed at a model server here, so none of them can.
 */
export function privateMemberProblem(
  member: { provider: Provider; model?: string },
  endpoints: readonly PrivateEndpoint[],
  level: PermissionLevel,
): PrivateMemberProblem | undefined {
  if (!privateLevelAllowed(level)) return level === 'auto' ? 'auto' : 'full';
  if (!isOpenProvider(member.provider)) return 'cli';
  const backend = member.model ? parseBackendModel(member.model)?.backend : undefined;
  if (!backend || isApiBackend(backend)) return 'model';
  const endpoint = endpoints.find((e) => e.id === backend);
  if (!endpoint) return 'model';
  return isLoopbackUrl(endpoint.baseUrl) ? undefined : 'remote';
}

/** The model connections a private project's members may use (those on this computer). */
export function privateEndpoints<E extends PrivateEndpoint>(endpoints: readonly E[]): E[] {
  return endpoints.filter((e) => isLoopbackUrl(e.baseUrl));
}

/**
 * Whether a group's privacy may change as asked (`Store.setTaskGroup()`), and what it is then: a private project
 * stays one while it lives (never a plain group again), and a project is made private only as it becomes one, with
 * no chat in it yet. `undefined` when refused. Modelled in `bend/privacy.bend` (`privacy_change`).
 */
export function privacyChange(o: {
  wasPrivate: boolean;
  wasProject: boolean;
  hasChats: boolean;
  /** It is to be a project (`on`), or a plain group again. */
  on: boolean;
  /** It is asked to be made private. */
  makePrivate: boolean;
}): { private: boolean } | undefined {
  if (!o.on && o.wasPrivate) return undefined;
  if (o.makePrivate && (!o.on || o.wasProject || o.hasChats)) return undefined;
  return { private: o.wasPrivate || o.makePrivate };
}

/**
 * Whether a chat may move between groups as private projects allow (`Store.relocate()`): a private project's chat
 * never leaves it, and a chat that said something never comes into one (a new chat, made in the project, is placed
 * there before its first message). Modelled in `bend/privacy.bend` (`move_allowed`).
 */
export function privateMoveAllowed(o: { same: boolean; fromPrivate: boolean; toPrivate: boolean; said: boolean }): boolean {
  if (o.same) return true;
  if (o.fromPrivate) return false;
  return !(o.toPrivate && o.said);
}

/** Whether a private project's chat may have this permission level (`PRIVATE_LEVELS`). */
export function privateLevelAllowed(level: PermissionLevel): boolean {
  return PRIVATE_LEVELS.includes(level);
}
