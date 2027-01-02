import type { ActionGuardRule, ActionGuardTier } from './types';

const TIER_RANK: Record<ActionGuardTier, number> = {
  read: 0,
  act: 1,
  send: 2,
};

/**
 * Linear-time glob match (supports `*` and `?`, case-insensitive).
 * Safe against catastrophic backtracking on untrusted patterns.
 */
export function matchToolPattern(pattern: string, toolName: string): boolean {
  const p = pattern.trim().toLowerCase();
  const s = toolName.trim().toLowerCase();
  if (!p || !s) return false;
  let pi = 0;
  let si = 0;
  let starIdx = -1;
  let matchIdx = 0;
  while (si < s.length) {
    if (pi < p.length && (p[pi] === '?' || p[pi] === s[si])) {
      pi++;
      si++;
    } else if (pi < p.length && p[pi] === '*') {
      starIdx = pi;
      matchIdx = si;
      pi++;
    } else if (starIdx !== -1) {
      pi = starIdx + 1;
      matchIdx++;
      si = matchIdx;
    } else {
      return false;
    }
  }
  while (pi < p.length && p[pi] === '*') pi++;
  return pi === p.length;
}

/**
 * Evaluates Action Guard rules for a tool call.
 * Rules can ONLY tighten the effective tier (`read` < `act` < `send`), never weaken it.
 */
export function evaluateActionGuard(
  toolName: string,
  baseTier: ActionGuardTier,
  rules: readonly ActionGuardRule[],
): { tier: ActionGuardTier; matchedRule?: ActionGuardRule } {
  let effectiveTier: ActionGuardTier = baseTier;
  let matchedRule: ActionGuardRule | undefined;
  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (!matchToolPattern(rule.toolPattern, toolName)) continue;
    if (TIER_RANK[rule.tier] >= TIER_RANK[effectiveTier]) {
      if (TIER_RANK[rule.tier] > TIER_RANK[effectiveTier] || !matchedRule) {
        effectiveTier = rule.tier;
        matchedRule = rule;
      }
    }
  }
  return matchedRule ? { tier: effectiveTier, matchedRule } : { tier: effectiveTier };
}

/**
 * Pure event-type filter check for Inbound Channels (`src/server/workspaceOpsRoutes.ts`).
 * Empty filter accepts all events; comma-separated filter accepts only case-insensitive exact matches.
 */
export function channelEventAccepted(eventFilter: string, eventType: string): boolean {
  if (!eventFilter.trim()) return true;
  const allowed = eventFilter
    .split(/[,，]/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (!allowed.length) return true;
  return allowed.includes(eventType.trim().toLowerCase());
}

/** Strictly matches only `/api/channels/<uuid-or-id>/ingest` on the isolated public ingress server. */
export const ISOLATED_CHANNEL_INGEST_RE = /^\/api\/channels\/([0-9a-f-]{8,64})\/ingest$/i;

/**
 * Pure admission gate for the dedicated isolated public channel ingress server (`src/server/channelTunnel.ts`).
 * Mirrors `isolated_ingress_allowed` in `bend/workspace_ops.bend`.
 */
export function isolatedIngressAllowed(o: {
  method: string;
  path: string;
  contentType: string;
  bodyWithinLimit: boolean;
  authOk: boolean;
}): boolean {
  const mediaType = o.contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  return (
    o.method.toUpperCase() === 'POST' &&
    ISOLATED_CHANNEL_INGEST_RE.test(o.path) &&
    mediaType === 'application/json' &&
    o.bodyWithinLimit &&
    o.authOk
  );
}

/**
 * Pure channel credential gate combining Bearer token and optional platform HMAC signature verification.
 * Mirrors `channel_auth_accepted` in `bend/workspace_ops.bend`.
 */
export function channelAuthAccepted(o: { enabled: boolean; bearerMatch: boolean; hmacConfigured: boolean; hmacValid: boolean }): boolean {
  if (!o.enabled) return false;
  return o.bearerMatch || (o.hmacConfigured && o.hmacValid);
}

export type CommonGuardPresetId = 'refund' | 'deploy' | 'mailSend' | 'bulkSend';

export interface CommonGuardPresetSpec {
  id: CommonGuardPresetId;
  toolPattern: string;
  tier: 'send';
}

/** Built-in quick-add guard preset definitions (localized labels/reasons live in `src/web/locales/`). */
export const COMMON_GUARD_PRESETS: readonly CommonGuardPresetSpec[] = [
  { id: 'refund', toolPattern: '*refund*', tier: 'send' },
  { id: 'deploy', toolPattern: '*deploy*', tier: 'send' },
  { id: 'mailSend', toolPattern: '*mail*send*', tier: 'send' },
  { id: 'bulkSend', toolPattern: '*klaviyo*send*', tier: 'send' },
];
