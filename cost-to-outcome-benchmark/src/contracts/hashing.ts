/**
 * Canonical hashing, identity keys, version normalization, and effort resolution.
 *
 * Reuses Harness Relay's `endpointEffort()` and `isEndpointCli()` directly
 * (Runner Architecture D8) so effort attribution never drifts from Relay.
 */

import crypto from 'node:crypto';
import { endpointEffort, isEndpointCli } from '../../../src/shared/types.ts';
import type { ConfigIdentity, HarnessProvider, ModelRoute } from './types.ts';

export const MODEL_NORMALIZATION_VERSION = 'model-norm/1.0.0';

/** Deterministic JSON stringification with recursively sorted object keys. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

export function sha256(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function sha256Object(value: unknown): string {
  return sha256(canonicalJson(value));
}

export function shortHash(input: string, len = 12): string {
  return sha256(input).slice(0, len);
}

/** HMAC-SHA256 for non-secret de-identified billing_identity_id / quota_pool_id (Runner §3.5). */
export function hmacId(salt: string, rawSecretIdentifier: string, prefix: string): string {
  const digest = crypto.createHmac('sha256', salt).update(rawSecretIdentifier).digest('hex').slice(0, 16);
  return `${prefix}_${digest}`;
}

/**
 * Compute `effort_effective` matching Harness Relay's `orchestrator.ts` + `endpointEffort()` (Spec §1.2, T2).
 */
export function resolveEffectiveEffort(harness: HarnessProvider, route: ModelRoute, effortRequested: string | null | undefined): string {
  const trimmed = effortRequested?.trim();
  if (route === 'endpoint' && isEndpointCli(harness)) {
    if (!trimmed) return 'cli_default';
    const mapped = endpointEffort(harness, trimmed);
    return mapped ?? 'dropped';
  }
  return trimmed ? trimmed : 'cli_default';
}

/** Spec §1.2: 7-field normalized hash for logical config_id. */
export function computeConfigId(identity: ConfigIdentity): string {
  return `cfg_${sha256Object({
    track: identity.track,
    harness: identity.harness,
    model_route: identity.model_route,
    api_protocol: identity.api_protocol,
    model_id: identity.model_id,
    effort_effective: identity.effort_effective,
    tool_profile: identity.tool_profile,
  }).slice(0, 16)}`;
}

export interface BuildKeyInputs {
  config_id: string;
  harness_version: string | null;
  bin_sha256: string | null;
  model_resolved_id: string | null;
  relay_commit: string;
  bench_profile_version: string;
  account_class: string;
  sandbox_class: string;
  billing_provider: string | null;
  billing_plan_id: string | null;
  /**
   * Blueprint §3.1 conservative mode includes quota_pool_id in config_build_id (1 pool = 1 build).
   * Spec v1.1 §14 Ruling 2 allows multi-pool merging when `pool_equivalence_id` is verified and
   * `mergeEquivalentPools` is true (quota_pool_id omitted from build key, recorded per trial).
   */
  quota_pool_id: string | null;
  pool_equivalence_id?: string | null;
  mergeEquivalentPools?: boolean;
}

export function computeConfigBuildId(inputs: BuildKeyInputs): string {
  const keyObj: Record<string, unknown> = {
    config_id: inputs.config_id,
    harness_version: inputs.harness_version,
    bin_sha256: inputs.bin_sha256,
    model_resolved_id: inputs.model_resolved_id,
    relay_commit: inputs.relay_commit,
    bench_profile_version: inputs.bench_profile_version,
    account_class: inputs.account_class,
    sandbox_class: inputs.sandbox_class,
    billing_provider: inputs.billing_provider,
    billing_plan_id: inputs.billing_plan_id,
  };
  if (inputs.mergeEquivalentPools && inputs.pool_equivalence_id) {
    keyObj.pool_equivalence_id = inputs.pool_equivalence_id;
  } else {
    keyObj.quota_pool_id = inputs.quota_pool_id;
  }
  return `bld_${sha256Object(keyObj).slice(0, 16)}`;
}

export function computeSlotId(batchId: string, configBuildId: string, taskId: string, trialIndex: number): string {
  return `slot_${sha256Object({ batch_id: batchId, config_build_id: configBuildId, task_id: taskId, trial_index: trialIndex }).slice(0, 16)}`;
}

export function computeDisplayName(identity: Pick<ConfigIdentity, 'harness' | 'model_id' | 'effort_effective'>): string {
  return `${identity.harness} / ${identity.model_id} / ${identity.effort_effective}`;
}

export function isModelAliasId(modelId: string, explicitLatest = false): boolean {
  if (explicitLatest) return true;
  const lower = modelId.toLowerCase();
  if (lower.includes('latest') || lower === 'auto' || lower === 'default') return true;
  // Require an explicit version date (YYYYMMDD or YYYY-MM-DD) or dotted/numbered release version
  const hasDate = /\d{4}-?\d{2}-?\d{2}/.test(lower);
  const hasSemver = /\d+\.\d+/.test(lower);
  return !hasDate && !hasSemver;
}

export function isBuildUnpinned(build: {
  model_is_alias: boolean;
  model_resolved_id: string | null;
  harness_version: string | null;
  bin_path?: string | null;
  bin_sha256?: string | null;
  build_flags?: string[];
}): boolean {
  if (build.model_is_alias && !build.model_resolved_id) return true;
  if (!build.harness_version) return true;
  if (build.bin_path !== undefined && !build.bin_path) return true;
  if (!build.bin_sha256) return true;
  if (build.build_flags?.includes('unpinned')) return true;
  return false;
}

const KNOWN_ALIAS_TABLE: Record<string, string> = {
  // Normalized canonical aliases for deterministic cross-provider matching
  'anthropic:claude-opus-4-6-20260205': 'anthropic:claude-opus-4-6-20260205',
  'anthropic:claude-sonnet-4-6-20260217': 'anthropic:claude-sonnet-4-6-20260217',
};

/**
 * Shared model version normalization (Spec §3.1 Rule 2 & Runner §4.4).
 *
 * Returns `{ normalized, unnormalizable }`.
 * - Strips provider prefixes (`models/`, `anthropic/`, `openai/`, etc.), lowercases,
 *   normalizes `YYYY-MM-DD` -> `YYYYMMDD` in version suffixes, collapses separators.
 * - Rejects unversioned aliases (`latest`, `auto`, `default`, blank) as `unnormalizable: true`
 *   so builds cannot be silently merged with pinned builds, while provenance isolation stays conservative.
 */
export function normalizeModelVersion(
  provider: string,
  raw: string | null | undefined,
): { normalized: string | null; unnormalizable: boolean } {
  if (!raw || !raw.trim()) {
    return { normalized: null, unnormalizable: true };
  }
  let s = raw.trim().toLowerCase();
  s = s.replace(/^(models\/|anthropic\/|openai\/|google\/|xai\/|meta\/|azure\/|bedrock\/)/, '');
  // Normalize date tokens YYYY-MM-DD -> YYYYMMDD
  s = s.replace(/(\d{4})-(\d{2})-(\d{2})/g, '$1$2$3');
  // Normalize @version suffix to -version
  s = s.replace(/@/g, '-');
  // Collapse whitespace / underscores to hyphens
  s = s.replace(/[\s_]+/g, '-');
  const prov = provider.trim().toLowerCase();
  const key = `${prov}:${s}`;
  if (KNOWN_ALIAS_TABLE[key]) {
    return { normalized: KNOWN_ALIAS_TABLE[key], unnormalizable: false };
  }
  if (isModelAliasId(s)) {
    return { normalized: null, unnormalizable: true };
  }
  return { normalized: key, unnormalizable: false };
}

/** Deterministic PRNG (Mulberry32) for seeded interleaved scheduling & reproducible bootstrap. */
export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seededShuffle<T>(items: readonly T[], seed: number): T[] {
  const arr = [...items];
  const rng = createSeededRng(seed);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}
