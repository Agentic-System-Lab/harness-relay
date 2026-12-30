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

export interface ActionGuardPreset {
  toolPattern: string;
  label: string;
  reason: string;
  tier: ActionGuardTier;
}

/** Built-in quick-add guard presets for common high-risk external actions. */
export const COMMON_GUARD_PRESETS: readonly ActionGuardPreset[] = [
  {
    toolPattern: '*refund*',
    label: '退款與帳務變更',
    reason: '涉及真實金流與退款，必須由本人確認後才執行。',
    tier: 'send',
  },
  {
    toolPattern: '*deploy*',
    label: '正式環境部署與發布',
    reason: '上線部署影響外部使用者，必須經由本人明確核准。',
    tier: 'send',
  },
  {
    toolPattern: '*mail*send*',
    label: '對外寄出電子郵件',
    reason: '發信給外部客戶或聯絡人前須經由人工確認內容。',
    tier: 'send',
  },
  {
    toolPattern: '*klaviyo*send*',
    label: '大量行銷推播與電子報',
    reason: '群發推播會同時送達大量訂閱者，必須先人工審核。',
    tier: 'send',
  },
];
