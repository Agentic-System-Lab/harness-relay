/*
 * Live-capability orchestration router for Labs Proactive (`delegate` suggestions).
 *
 * Unlike Coco's parametric-knowledge guessing of external tools, `ProactiveRouter` grounds every
 * delegation recommendation in Harness Relay's actual local state:
 * - Zero-spawn cached provider statuses & usage (`ProviderService.peekStatuses/peekUsage`)
 * - Zero-spawn cached native MCP/Skills probes (`NativeSetupService.peekKnown`)
 * - Known safe working directories from recent conversations / projects (validated via `writeRefusal`)
 * - User's project preferences (most recently used provider in that folder)
 * - Soft budget / quota awareness and safe permission clamping (`proactiveDelegatePermission`)
 */

import { existsSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { proactiveDelegatePermission } from '../shared/proactive';
import {
  accountUsable,
  isOpenProvider,
  providerLabel,
  type AccountUsage,
  type AgentConfig,
  type ProactiveIntent,
  type ProactiveRoutePreview,
  type Provider,
  type ProviderStatus,
} from '../shared/types';
import type { NativeSetupService } from './native';
import type { ProviderService } from './providers';
import type { SettingsStore } from './settings';

export interface RecentConversationRef {
  cwd?: string;
  updatedAt: number;
  agents: Pick<AgentConfig, 'name' | 'provider'>[];
}

export interface DelegationIntent {
  intent: ProactiveIntent;
  complexity: 'quick' | 'deep';
  needsWrite: boolean;
  cwdHint?: string;
  capabilityHints: readonly string[];
}

export interface ProactiveRouterDeps {
  settings: Pick<SettingsStore, 'lead' | 'defaultCwd' | 'defaultExtraCwds' | 'backends'>;
  providers: Pick<ProviderService, 'peekStatuses' | 'peekUsage'>;
  native: Pick<NativeSetupService, 'peekKnown'>;
  /** Recent conversations (newest first) used to match known safe `cwd`s and folder habits. */
  recentConversations: () => readonly RecentConversationRef[];
  /** Whether edit mode is allowed for a folder (`relayFolderRefusal` check). */
  isEditAllowed: (cwd: string) => boolean;
  /** Whether a directory exists on disk (swappable in unit tests). */
  isDirectory?: (dir: string) => boolean;
}

const defaultIsDirectory = (dir: string): boolean => {
  try {
    return Boolean(dir) && existsSync(dir) && statSync(dir).isDirectory();
  } catch {
    return false;
  }
};

/** Lowest remaining percentage across an account's reported rate limits (100 = plenty, 0 = exhausted). */
export function remainingQuotaPercent(usage: AccountUsage | undefined): number {
  if (!usage || usage.limits.length === 0) return 100;
  let minRemaining = 100;
  for (const limit of usage.limits) {
    if (typeof limit.usedPercent === 'number' && Number.isFinite(limit.usedPercent)) {
      minRemaining = Math.min(minRemaining, Math.max(0, 100 - limit.usedPercent));
    }
  }
  return minRemaining;
}

/**
 * Resolves `cwdHint` strictly against directories the user has already opened in Harness Relay
 * (never trusting an arbitrary path scraped from a screenshot).
 */
export function resolveSafeCwd(
  cwdHint: string | undefined,
  conversations: readonly RecentConversationRef[],
  defaultCwd: string,
  isDir: (p: string) => boolean,
): { cwd?: string; matchedKnown: boolean } {
  const hint = cwdHint?.trim().toLowerCase() ?? '';
  const knownCwds = new Map<string, number>();
  for (const c of conversations) {
    if (c.cwd && !knownCwds.has(c.cwd)) knownCwds.set(c.cwd, c.updatedAt);
  }
  if (hint) {
    // 1. Exact path match against known folders.
    for (const dir of knownCwds.keys()) {
      if (dir.toLowerCase() === hint && isDir(dir)) return { cwd: dir, matchedKnown: true };
    }
    // 2. Folder basename match (e.g. IDE window title "harness-relay — file.ts").
    for (const dir of knownCwds.keys()) {
      const base = basename(dir).toLowerCase();
      if (base.length >= 2 && (hint.includes(base) || (hint.length >= 3 && base.includes(hint))) && isDir(dir)) {
        return { cwd: dir, matchedKnown: true };
      }
    }
  }
  if (defaultCwd && isDir(defaultCwd)) return { cwd: defaultCwd, matchedKnown: false };
  return { cwd: undefined, matchedKnown: false };
}

interface Candidate {
  provider: Provider;
  account: string;
  score: number;
  matchedTools: string[];
  quotaPct: number;
  reasonParts: string[];
}

export class ProactiveRouter {
  private readonly isDir: (p: string) => boolean;

  constructor(private readonly deps: ProactiveRouterDeps) {
    this.isDir = deps.isDirectory ?? defaultIsDirectory;
  }

  /**
   * Computes a grounded, zero-spawn route preview for a proactive `delegate` suggestion.
   * Always enforces `proactiveDelegatePermission()` so untrusted prompts never bypass worktree
   * isolation or `approvals: 'ask'` / `'deny'`.
   */
  route(spec: DelegationIntent): ProactiveRoutePreview {
    const convs = this.deps.recentConversations();
    const { cwd, matchedKnown } = resolveSafeCwd(spec.cwdHint, convs, this.deps.settings.defaultCwd, this.isDir);
    const hasSafeFolder = Boolean(cwd && matchedKnown);
    const editAllowed = Boolean(cwd && this.deps.isEditAllowed(cwd));
    const perm = proactiveDelegatePermission(spec.needsWrite, hasSafeFolder, editAllowed);
    const permission: ProactiveRoutePreview['permission'] =
      perm.permission === 'edit' && perm.isolatedWorktree ? 'worktree-ask' : 'read-only';

    const statuses = this.deps.providers.peekStatuses();
    const candidates = this.rankCandidates(spec, statuses, convs, cwd);
    const top = candidates[0];

    // Deep or multi-capability tasks benefit from Harness Relay's full Auto-team Planner.
    if (spec.complexity === 'deep' || (spec.intent === 'code_edit' && spec.capabilityHints.length >= 2)) {
      return {
        strategy: 'auto-team',
        ...(top ? { provider: top.provider, account: top.account || undefined } : {}),
        ...(cwd ? { cwd } : {}),
        permission,
        ...(top?.matchedTools.length ? { matchedTools: top.matchedTools } : {}),
        reason: top
          ? `Auto-team (${providerLabel(top.provider, statuses)} available, quota ${Math.round(top.quotaPct)}%)`
          : 'Auto-team planned from available signed-in CLIs',
      };
    }

    if (top) {
      return {
        strategy: 'single',
        provider: top.provider,
        ...(top.account ? { account: top.account } : {}),
        ...(cwd ? { cwd } : {}),
        permission,
        ...(top.matchedTools.length ? { matchedTools: top.matchedTools } : {}),
        reason: top.reasonParts.join(' · ') || `${providerLabel(top.provider, statuses)} ready`,
      };
    }

    // Fallback when no cached provider statuses exist yet: let Auto-team resolve at click time.
    const lead = this.deps.settings.lead;
    return {
      strategy: 'auto-team',
      ...(lead.provider ? { provider: lead.provider } : {}),
      ...(cwd ? { cwd } : {}),
      permission,
      reason: 'Auto-team will pick the best available agent when started',
    };
  }

  private rankCandidates(
    spec: DelegationIntent,
    statuses: readonly ProviderStatus[],
    convs: readonly RecentConversationRef[],
    cwd: string | undefined,
  ): Candidate[] {
    const lead = this.deps.settings.lead;
    const folderHabit = new Map<Provider, number>();
    if (cwd) {
      for (const c of convs) {
        if (c.cwd !== cwd) continue;
        for (const a of c.agents) folderHabit.set(a.provider, (folderHabit.get(a.provider) ?? 0) + 1);
      }
    }

    const hints = spec.capabilityHints.map((h) => h.toLowerCase());
    const out: Candidate[] = [];
    for (const s of statuses) {
      if (!s.installed || s.tooOld) continue;
      const accounts = s.accounts?.length ? s.accounts : [{ id: '', auth: s.auth, usingStoredApiKey: s.usingStoredApiKey }];
      for (const acc of accounts) {
        if (!accountUsable(acc)) continue;
        const usage = this.deps.providers.peekUsage(s.provider, acc.id);
        const quotaPct = remainingQuotaPercent(usage);
        // Skip accounts that are visibly exhausted unless nothing else is available.
        let score = 50;
        const reasonParts: string[] = [];
        const matchedTools: string[] = [];

        if (quotaPct < 10) {
          score -= 35;
          reasonParts.push(`low quota (${Math.round(quotaPct)}%)`);
        } else if (quotaPct < 30) {
          score -= 10;
        } else {
          score += 5;
        }

        // Open agents running on local Ollama are great low-cost picks for quick non-complex tasks.
        if (isOpenProvider(s.provider) && spec.complexity === 'quick') {
          score += 6;
          reasonParts.push('local/open');
        }

        // Folder habit bonus: user frequently uses this CLI in this project.
        const habitCount = folderHabit.get(s.provider) ?? 0;
        if (habitCount > 0) {
          score += Math.min(18, habitCount * 4);
          reasonParts.push('used in this folder');
        }

        // Lead agent tie-breaker.
        if (s.provider === lead.provider && (!lead.account || lead.account === acc.id)) {
          score += 8;
        }

        // Zero-spawn native MCP / Skills match in this folder.
        if (cwd && hints.length > 0) {
          const probe = this.deps.native.peekKnown(s.provider, cwd, acc.id || undefined);
          if (probe) {
            for (const mcp of probe.mcpServers) {
              if (mcp.leftOut || mcp.status === 'disabled') continue;
              const name = mcp.name.toLowerCase();
              if (hints.some((h) => h.includes(name) || name.includes(h.replace(/^mcp:/, '')))) {
                score += 20;
                matchedTools.push(`mcp:${mcp.name}`);
              }
            }
            for (const sk of probe.skills) {
              if (sk.leftOut) continue;
              const name = sk.name.toLowerCase();
              if (hints.some((h) => h.includes(name) || name.includes(h.replace(/^skill:/, '')))) {
                score += 12;
                matchedTools.push(`skill:${sk.name}`);
              }
            }
          }
        }
        if (matchedTools.length > 0) reasonParts.push(`tools: ${matchedTools.slice(0, 3).join(', ')}`);

        out.push({ provider: s.provider, account: acc.id, score, matchedTools, quotaPct, reasonParts });
      }
    }

    return out.sort((a, b) => b.score - a.score);
  }
}
