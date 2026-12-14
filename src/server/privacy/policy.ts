/*
 * Private projects (docs/architecture.md, "Private projects"): the policy the server keeps for them, in one place
 * the orchestrator, the routes and the background features ask. A project is made private when it is made (its
 * `TaskGroupInfo.privacy`, schema 79) and stays so; its chats are its private workspace. This version has mode M1,
 * enforced by policy, not by a runtime of its own: every channel by which Harness Relay itself would hand a private
 * chat's words to a model, a service or another chat is closed (`channels.ts`), its members are open agents on a
 * model server on this computer in Harness Relay's own sandbox (`membership.ts`), and every run and inference
 * request goes through one gate (`egressGate.ts`). It makes no claim of hard isolation: an agent below full access
 * in another chat, or anything else the user runs, may still read what this computer holds where no sandbox keeps
 * it (see the architecture's "What it does not cover").
 */
import { join } from 'node:path';
import type { Store } from '../store';
import { overlaps, type PrivatePlace } from '../protect';
import type { ModelBackendStore } from '../backends';
import type { RunBackends } from '../agents/types';
import {
  parseBackendModel,
  permissionLevel,
  type AgentConfig,
  type ConversationSettings,
  type PrivacyMode,
  type PrivacyReadiness,
} from '../../shared/types';
import { privateEndpoints, type PrivateEndpoint } from '../../shared/privacy';
import { assertChannel, type Channel } from './channels';
import { instancePrivacyConstraints, type InstancePrivacyConstraints } from './domains';
import { assertLevel, assertMember, loopbackHost, privacyReadiness, type ReadinessInputs } from './membership';
import { PrivacyRefusal } from './channels';
import { t } from '../i18n';

export { assertChannel, channelOpen, PrivacyRefusal, CHANNELS, type Channel } from './channels';
export { assertDestination, type Destination } from './egressGate';

/** Where the server listens, and whether it is shared over Tailscale now: set at startup (`index.ts`). */
export interface ServingFacts {
  host: string;
  allowedHosts: readonly string[];
  /** Whether `tailscale serve` sends this server's port on now (asked only while a tailnet name is allowed). */
  tailscale?: () => Promise<boolean>;
  /** The server's own environment, read for model keys (`process.env` but in tests). */
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** Whether a dedicated sealed storage domain (`RELAY_SEALED_DIR`) is active on this instance (SPLIT §5.4). */
  sealedDomain?: boolean;
  /** Optional commercial entitlement check for private-workspace turn execution (defense-in-depth). */
  privateWorkspaceAllowed?: () => boolean | Promise<boolean>;
}

/** How long Tailscale's answer is kept: it is asked before each private turn and each readiness check. */
const TAILSCALE_KEPT_MS = 30_000;

export class PrivacyPolicy {
  private facts: ServingFacts = { host: '127.0.0.1', allowedHosts: [] };
  private served?: { at: number; on: boolean };

  constructor(
    private store: Pick<Store, 'privacyOf' | 'privacyOfGroup' | 'privateGroupIds' | 'privateConversationIds' | 'privateProjects'>,
    private backends: Pick<ModelBackendStore, 'view'>,
  ) {}

  /** Whether commercial private-workspace execution is allowed (defaults to true when unconfigured in unit tests). */
  async isPrivateWorkspaceAllowed(): Promise<boolean> {
    if (!this.facts.privateWorkspaceAllowed) return true;
    try {
      return Boolean(await this.facts.privateWorkspaceAllowed());
    } catch {
      return false;
    }
  }

  /** Told at startup where the server listens (tests leave it on 127.0.0.1 alone). */
  configure(facts: ServingFacts): void {
    this.facts = facts;
    this.served = undefined;
  }

  /** A conversation's privacy mode: its project's, when it is a chat of a private project. */
  of(convId: string | undefined): PrivacyMode | undefined {
    return convId ? this.store.privacyOf(convId) : undefined;
  }

  /** A group's privacy mode (a private project's). */
  ofGroup(groupId: string | null | undefined): PrivacyMode | undefined {
    return this.store.privacyOfGroup(groupId);
  }

  /** Whether any private project exists: what reads the user's own sessions outside Harness Relay stays off then. */
  anyPrivate(): boolean {
    return this.store.privateGroupIds().length > 0;
  }

  /** The chats of private projects, left out of everything that reads across chats. */
  privateChats(): Set<string> {
    return this.store.privateConversationIds();
  }

  /**
   * Where private projects keep what their chats say and make: their folders and their chats' worktrees
   * (`<data>/worktrees/<chat>`), kept from every other run below full access (`setPrivatePlaces()` in `protect.ts`).
   */
  places(worktrees: string): PrivatePlace[] {
    return this.store
      .privateProjects()
      .flatMap((p) => [
        ...(p.root ? [{ groupId: p.groupId, path: p.root }] : []),
        ...p.chats.map((id) => ({ groupId: p.groupId, path: join(worktrees, id) })),
      ]);
  }

  /** Instance-wide privacy constraints (SPLIT §5.4): when a sealed domain exists, full access and unsandboxed CLIs are disabled. */
  constraints(): InstancePrivacyConstraints {
    return instancePrivacyConstraints(Boolean(this.facts.sealedDomain));
  }

  /**
   * A private project's chat as it is made or changed (`POST /api/conversations`, `PATCH`): its team picked by the
   * user (no auto team), of members that may work there (`privateMemberProblem()`), below full access and without
   * Approve for me (`assertLevel()`); lead review off, as the lead member never reads it. Returns the settings to
   * keep; refuses (throws `PrivacyRefusal`) what cannot be. Also enforces instance-wide sealed-domain constraints
   * (`instancePrivacyConstraints`) across every chat when a sealed domain is configured.
   */
  checkChat<S extends ConversationSettings>(
    privacy: PrivacyMode | undefined,
    agents: readonly Pick<AgentConfig, 'provider' | 'model' | 'name'>[],
    settings: S,
  ): S {
    const constraints = this.constraints();
    const level = permissionLevel(settings);
    if (!constraints.allowFullAccess && level === 'full') {
      throw new PrivacyRefusal('sealed-domain', 'Full access is disabled while a sealed domain is configured on this instance');
    }
    if (!constraints.allowUnsandboxedCli) {
      for (const a of agents) {
        if (a.provider === 'cursor' || a.provider === 'antigravity') {
          throw new PrivacyRefusal(
            'sealed-domain',
            `Unsandboxed CLI "${a.provider}" is disabled while a sealed domain is configured on this instance`,
          );
        }
      }
    }
    if (!privacy) return settings;
    if (settings.autoTeam === true || !agents.length) throw new PrivacyRefusal('lead.team', t().privateNoTeam);
    assertLevel(privacy, level);
    const endpoints = this.allEndpoints();
    for (const a of agents) assertMember(privacy, a, endpoints, level);
    return settings.leadReview ? { ...settings, leadReview: false } : settings;
  }

  /** The private project whose folder one of these folders is in, or holds; none for folders of no private project. */
  folderOwner(cwds: readonly string[]): string | undefined {
    if (!cwds.length) return undefined;
    for (const p of this.store.privateProjects()) {
      const root = p.root;
      if (root && cwds.some((c) => overlaps(c, root))) return p.groupId;
    }
    return undefined;
  }

  /**
   * Refuses a chat's folders when one is in a private project's folder, or holds it, and the chat is not that
   * project's: no other chat's run works there, whatever its permission.
   */
  checkFolders(groupId: string | null | undefined, cwds: readonly string[]): void {
    const owner = this.folderOwner(cwds);
    if (owner && owner !== groupId) throw new PrivacyRefusal('move', t().privateFolder);
  }

  /** Refuses (throws `PrivacyRefusal`) a channel closed for this conversation. */
  assert(convId: string | undefined, channel: Channel): void {
    assertChannel(this.of(convId), channel);
  }

  /** Refuses a channel closed for a chat of this group (a new chat about to join it). */
  assertGroup(groupId: string | null | undefined, channel: Channel): void {
    assertChannel(this.ofGroup(groupId), channel);
  }

  /** The user's model connections on this computer: the only ones a private chat's members may use. */
  endpoints(): PrivateEndpoint[] {
    return privateEndpoints(this.backends.view().endpoints.map((e) => ({ id: e.id, baseUrl: e.baseUrl })));
  }

  /** The user's model connections, every one (`privateMemberProblem()` tells a remote one apart). */
  allEndpoints(): PrivateEndpoint[] {
    return this.backends.view().endpoints.map((e) => ({ id: e.id, baseUrl: e.baseUrl }));
  }

  /** What keeps this Harness Relay from running a private project's turns now (`GET /api/privacy`). */
  async readiness(): Promise<PrivacyReadiness> {
    const f = this.facts;
    // A tailnet name alone is what the desktop app adds when Tailscale is up: the server is reached through it only
    // while `tailscale serve` sends its port on. Any other name is an address the server is reached at from elsewhere.
    const tailnet = f.allowedHosts.filter((h) => h.toLowerCase().endsWith('.ts.net'));
    const others = f.allowedHosts.filter((h) => !tailnet.includes(h));
    const inputs: ReadinessInputs = {
      env: f.env ?? process.env,
      host: f.host,
      allowedHosts: others,
      tailscale: tailnet.length > 0 && (await this.servedOverTailscale()),
      platform: f.platform ?? process.platform,
    };
    return privacyReadiness(inputs);
  }

  /** Whether the server listens on this computer's own address only. */
  loopbackOnly(): boolean {
    return loopbackHost(this.facts.host);
  }

  private async servedOverTailscale(): Promise<boolean> {
    const now = Date.now();
    if (this.served && now - this.served.at < TAILSCALE_KEPT_MS) return this.served.on;
    let on: boolean;
    try {
      // Not known (Tailscale not found, or it did not answer): taken as shared, so nothing runs on a guess.
      on = this.facts.tailscale ? await this.facts.tailscale() : true;
    } catch {
      on = true;
    }
    this.served = { at: now, on };
    return on;
  }
}

/**
 * The model backends a private chat's member is given for its run: the one endpoint its model is on, and no API
 * key (its CLI could reach another backend with one, where Harness Relay's sandbox lets it reach its own model).
 */
export function privateBackends(b: RunBackends, model: string | undefined): RunBackends {
  const backend = model ? parseBackendModel(model)?.backend : undefined;
  return { apis: {}, endpoints: b.endpoints.filter((e) => e.id === backend) };
}
