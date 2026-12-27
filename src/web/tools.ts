// The tool library as the team editor and Settings show it: the items an agent can be given, and its exceptions.

import { allToolProviders } from '../shared/customAcp';
import {
  MEMORY_SCOPES,
  PROVIDERS,
  providerLabel,
  agentHasTool,
  isCustomAcpProvider,
  isOpenProvider,
  toolKey,
  type AgentConfig,
  type CustomAcpHarnessView,
  type CustomAcpProvider,
  type MemoryScope,
  type Provider,
  type ProviderStatus,
  type ToolKind,
  type ToolLibraryView,
} from '../shared/types';
import type { Messages } from './locales/zh-TW';

export interface ToolItem {
  key: string;
  kind: ToolKind;
  /** Server or skill name; for memory, its part: 'all' or a CLI. */
  name: string;
  /** The CLIs whose agents get it unless they turn it off. */
  providers: Provider[];
  /** True when every provider (built-in and custom ACP) gets it by default unless turned off. */
  allByDefault?: true;
  /** Why it cannot be used right now (a skill without SKILL.md…). */
  problem?: string;
}

/** Ordered list of tool-eligible providers in Settings: built-in CLIs followed by currently configured custom ACP CLIs. */
export function toolProviderChoices(customAcp?: readonly Pick<CustomAcpHarnessView, 'provider'>[]): Provider[] {
  return allToolProviders((customAcp ?? []).map((h) => h.provider));
}

/** Ordered list of memory scopes in Settings: 'all', built-in CLIs, and currently configured custom ACP CLIs. */
export function memoryScopeChoices(customAcp?: readonly Pick<CustomAcpHarnessView, 'provider'>[]): MemoryScope[] {
  return ['all', ...toolProviderChoices(customAcp)];
}

/** Who gets a library item by default, in a few words (`all`: the CLIs that can get it right now). */
export function givenToText(
  providers: readonly Provider[],
  t: Messages,
  all: readonly Provider[] = PROVIDERS,
  onDemand?: boolean,
  customAcp?: readonly Pick<CustomAcpHarnessView, 'id' | 'name'>[] | readonly ProviderStatus[],
): string {
  const active = all.filter((p) => providers.includes(p));
  if (active.length === all.length) return t.tools.allMembers;
  if (!active.length) return onDemand ? t.tools.onDemand : t.tools.offByDefault;
  return t.tools.onlyFor(active.map((p) => providerLabel(p, customAcp)).join(t.common.listSeparator));
}

/** Everything in the library an agent can be given: MCP servers, skills, then the memory parts that have text. */
export function toolItems(lib: ToolLibraryView): ToolItem[] {
  const customMemoryScopes = Object.keys(lib.memory).filter(isCustomAcpProvider) as CustomAcpProvider[];
  const scopes: MemoryScope[] = [...MEMORY_SCOPES, ...customMemoryScopes];
  return [
    ...lib.mcpServers.map<ToolItem>((s) => ({ key: toolKey('mcp', s.id), kind: 'mcp', name: s.name, providers: s.providers })),
    ...lib.skills.map<ToolItem>((s) => ({
      key: toolKey('skill', s.path),
      kind: 'skill',
      name: s.name,
      providers: s.providers,
      ...(s.problem ? { problem: s.problem } : {}),
    })),
    ...scopes
      .filter((scope) => (lib.memory[scope] ?? '').trim())
      .map<ToolItem>((scope) => ({
        key: toolKey('memory', scope),
        kind: 'memory',
        name: scope,
        providers: scope === 'all' ? [...PROVIDERS, ...customMemoryScopes] : [scope],
        ...(scope === 'all' ? { allByDefault: true as const } : {}),
      })),
    // Harness Relay's own tools, while this server can give them, once a group is given to some CLI
    // or enabled on-demand: one given to none and not on-demand is not in the library yet.
    ...(lib.gateway.available
      ? lib.relayTools
          .filter((g) => g.providers.length || g.onDemand)
          .map<ToolItem>((g) => ({ key: toolKey('relay', g.group), kind: 'relay', name: g.group, providers: g.providers }))
      : []),
  ];
}

/**
 * What a member's CLI loads besides the tool library, as its Tools say it: a CLI with a sign-in loads
 * its own setup, which Settings lists for each account; an open agent runs with a config folder of Harness
 * Relay's own instead of its own one in the user's home, which is not read (docs/open-agents.md,
 * "Agent homes"); what else it loads (a project's skills, Cline's ~/.agents) Settings lists.
 */
export function ownSetupText(
  t: Messages,
  provider: Provider,
  custom?: readonly Pick<CustomAcpHarnessView, 'id' | 'name'>[] | readonly ProviderStatus[],
): string {
  const cli = providerLabel(provider, custom);
  return isOpenProvider(provider) ? t.team.toolsOwnSetup.open(cli) : t.team.toolsOwnSetup.own(cli);
}

/** A member's Tools while the tool library is empty: not "no tools", but what its CLI loads anyway. */
export const emptyLibraryText = (
  t: Messages,
  provider: Provider,
  custom?: readonly Pick<CustomAcpHarnessView, 'id' | 'name'>[] | readonly ProviderStatus[],
): string => t.team.toolsEmpty(ownSetupText(t, provider, custom));

/**
 * A member's Tools while the tool library holds nothing for its CLI: only other CLIs' memory notes,
 * which `itemsFor` leaves out. Not "empty", which it is not.
 */
export const noneForCliText = (
  t: Messages,
  provider: Provider,
  custom?: readonly Pick<CustomAcpHarnessView, 'id' | 'name'>[] | readonly ProviderStatus[],
): string => t.team.toolsNoneForCli(ownSetupText(t, provider, custom));

/** The hint over a member's tool library items: they come on top of what its CLI loads by itself. */
export const toolsHintText = (
  t: Messages,
  provider: Provider,
  custom?: readonly Pick<CustomAcpHarnessView, 'id' | 'name'>[] | readonly ProviderStatus[],
): string => t.team.toolsHint(ownSetupText(t, provider, custom));

/**
 * The items that apply to an agent of `provider`: all but the memory parts for other CLIs. Harness
 * Relay's own tools apply to every CLI (Grok's, Muse Code's, custom ACP harnesses' and the open agents'
 * in full access only).
 */
export function itemsFor(items: ToolItem[], provider: Provider): ToolItem[] {
  return items.filter((i) => i.kind !== 'memory' || i.name === 'all' || i.name === provider);
}

/** On for an agent of `provider` unless it turns it off. */
export function defaultOn(item: ToolItem, provider: Provider): boolean {
  return Boolean(item.allByDefault) || item.providers.includes(provider);
}

/** Whether the agent gets the item (usable or not). */
export function hasTool(agent: Pick<AgentConfig, 'tools' | 'provider'>, item: ToolItem): boolean {
  return agentHasTool(agent, item.key, defaultOn(item, agent.provider));
}

/**
 * The agent's exceptions after turning `item` on or off: matching the default for its CLI removes
 * the exception, and no exceptions at all is undefined.
 */
export function setTool(agent: Pick<AgentConfig, 'tools' | 'provider'>, item: ToolItem, on: boolean): AgentConfig['tools'] {
  const next = { ...(agent.tools ?? {}) };
  if (on === defaultOn(item, agent.provider)) delete next[item.key];
  else next[item.key] = on;
  return Object.keys(next).length ? next : undefined;
}
