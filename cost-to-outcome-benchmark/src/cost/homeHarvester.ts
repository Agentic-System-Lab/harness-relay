/**
 * HOME Session Harvesters for the 12 Harness Relay CLIs (Phase 2 — Runner §4.1, §4.3, V7).
 *
 * Because every Trial Pod starts with a completely fresh bench HOME, any session files
 * written under the CLI's whitelisted session directory belong exclusively to this execution.
 * Login/credential files are NEVER read or archived.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { HarnessProvider, UsageEvent } from '../contracts/types.ts';
import { HARNESS_PROFILES } from '../runner/harnessProfiles.ts';

export interface HomeHarvestInput {
  harness: HarnessProvider;
  home_dir: string;
  execution_id: string;
  billing_provider: string | null;
  quota_pool_id: string | null;
  model_sku: string | null;
}

function collectFilesRecursive(dir: string, exts: string[]): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  const stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) stack.push(full);
      else if (exts.some((e) => ent.name.endsWith(e))) out.push(full);
    }
  }
  return out.sort();
}

function numOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * Parse whitelisted HOME session artifacts into normalized UsageEvent[] (priority 2 after Gateway).
 */
export function harvestHomeUsageEvents(input: HomeHarvestInput): UsageEvent[] {
  const profile = HARNESS_PROFILES[input.harness];
  if (profile.home_harvest_paths.length === 0) return [];

  const events: UsageEvent[] = [];
  let seq = 0;

  for (const rel of profile.home_harvest_paths) {
    const fullRoot = path.join(input.home_dir, rel);
    const files = collectFilesRecursive(fullRoot, ['.jsonl', '.json']);
    for (const file of files) {
      const rawText = fs.readFileSync(file, 'utf8').trim();
      if (!rawText) continue;

      const records: Array<Record<string, unknown>> = [];
      if (file.endsWith('.jsonl')) {
        for (const line of rawText.split(/\r?\n/)) {
          const t = line.trim();
          if (!t.startsWith('{')) continue;
          try {
            records.push(JSON.parse(t) as Record<string, unknown>);
          } catch {
            // Skip malformed line
          }
        }
      } else {
        try {
          const parsed = JSON.parse(rawText) as unknown;
          if (Array.isArray(parsed)) {
            for (const item of parsed) {
              if (item && typeof item === 'object') records.push(item as Record<string, unknown>);
            }
          } else if (parsed && typeof parsed === 'object') {
            records.push(parsed as Record<string, unknown>);
          }
        } catch {
          continue;
        }
      }

      for (const rec of records) {
        const extracted = parseCliSessionRecord(input, rec, ++seq, file);
        if (extracted) events.push(extracted);
      }
    }
  }

  return events;
}

function parseCliSessionRecord(input: HomeHarvestInput, rec: Record<string, unknown>, seq: number, sourceFile: string): UsageEvent | null {
  const profile = HARNESS_PROFILES[input.harness];
  const msgObj = (rec.message && typeof rec.message === 'object' ? rec.message : rec) as Record<string, unknown>;
  const payloadObj = rec.payload && typeof rec.payload === 'object' ? (rec.payload as Record<string, unknown>) : null;
  const payloadInfo = payloadObj?.info && typeof payloadObj.info === 'object' ? (payloadObj.info as Record<string, unknown>) : null;
  const codexLastUsage =
    payloadInfo?.last_token_usage && typeof payloadInfo.last_token_usage === 'object'
      ? (payloadInfo.last_token_usage as Record<string, unknown>)
      : null;
  const usage = (
    msgObj.usage && typeof msgObj.usage === 'object'
      ? msgObj.usage
      : rec.usage && typeof rec.usage === 'object'
        ? rec.usage
        : rec.aggregateUsage && typeof rec.aggregateUsage === 'object'
          ? rec.aggregateUsage
          : codexLastUsage
  ) as Record<string, unknown> | null;

  if (!usage) return null;

  const modelSku = (typeof msgObj.model === 'string' && msgObj.model) || (typeof rec.model === 'string' && rec.model) || input.model_sku;

  const eventId =
    (typeof rec.requestId === 'string' && rec.requestId) ||
    (typeof rec.event_id === 'string' && rec.event_id) ||
    `home_${input.harness}_${input.execution_id}_${seq}`;

  if (input.harness === 'claude') {
    const inUncached = numOrNull(usage.input_tokens);
    const cacheRead = numOrNull(usage.cache_read_input_tokens) ?? (inUncached !== null ? 0 : null);
    const cacheWrite = numOrNull(usage.cache_creation_input_tokens);
    const outTok = numOrNull(usage.output_tokens);
    if (inUncached === null && outTok === null) return null;
    return {
      event_id: eventId,
      attempt: 1,
      component: 'member',
      billing_identity_id: input.quota_pool_id ? `bid_${input.quota_pool_id}` : null,
      quota_pool_id: input.quota_pool_id,
      billing_provider: input.billing_provider ?? 'anthropic',
      model_sku: modelSku,
      billing_plan_id: null,
      tariff_key: 'standard',
      usage_semantics_version: profile.usage_semantics_version,
      evidence_ref: `home://${path.basename(sourceFile)}#${seq}`,
      normalized: {
        input_uncached: inUncached,
        cache_read: cacheRead,
        cache_write_by_class: cacheWrite && cacheWrite > 0 ? { '5m': cacheWrite } : {},
        output_nonreasoning: outTok,
        reasoning: outTok !== null ? 0 : null,
        credits_by_class: null,
      },
      cache_evidence_ref: null,
      batch_warm_cache: (cacheRead ?? 0) > 0 ? 'possible' : 'none',
    };
  }

  if (input.harness === 'codex') {
    // Codex inputTokens already includes cachedInputTokens; outputTokens already includes reasoningOutputTokens (Inventory §2.3)
    const inTotal = numOrNull(usage.inputTokens) ?? numOrNull(usage.input_tokens);
    const cached = numOrNull(usage.cachedInputTokens) ?? numOrNull(usage.cached_input_tokens) ?? (inTotal !== null ? 0 : null);
    const outTotal = numOrNull(usage.outputTokens) ?? numOrNull(usage.output_tokens);
    const reasoning = numOrNull(usage.reasoningOutputTokens) ?? numOrNull(usage.reasoning_output_tokens) ?? (outTotal !== null ? 0 : null);
    if (inTotal === null && outTotal === null) return null;
    return {
      event_id: eventId,
      attempt: 1,
      component: 'member',
      billing_identity_id: input.quota_pool_id ? `bid_${input.quota_pool_id}` : null,
      quota_pool_id: input.quota_pool_id,
      billing_provider: input.billing_provider ?? 'openai',
      model_sku: modelSku,
      billing_plan_id: null,
      tariff_key: 'standard',
      usage_semantics_version: profile.usage_semantics_version,
      evidence_ref: `home://${path.basename(sourceFile)}#${seq}`,
      normalized: {
        input_uncached: inTotal !== null && cached !== null ? inTotal - cached : null,
        cache_read: cached,
        cache_write_by_class: {},
        output_nonreasoning: outTotal !== null && reasoning !== null ? outTotal - reasoning : null,
        reasoning,
        credits_by_class: null,
      },
      cache_evidence_ref: null,
      batch_warm_cache: (cached ?? 0) > 0 ? 'possible' : 'none',
    };
  }

  // Open agents (goose, cline, openhands, opencode): preserve null when omitted (T5!)
  const inTok = numOrNull(usage.inputTokens) ?? numOrNull(usage.input_tokens) ?? numOrNull(usage.prompt_tokens);
  const outTok = numOrNull(usage.outputTokens) ?? numOrNull(usage.output_tokens) ?? numOrNull(usage.completion_tokens);
  const cacheRead = numOrNull(usage.cacheReadTokens) ?? numOrNull(usage.cache_read_input_tokens);
  const reasoning = numOrNull(usage.reasoningTokens) ?? numOrNull(usage.reasoning_tokens);
  if (inTok === null && outTok === null) return null;

  return {
    event_id: eventId,
    attempt: 1,
    component: 'member',
    billing_identity_id: input.quota_pool_id ? `bid_${input.quota_pool_id}` : null,
    quota_pool_id: input.quota_pool_id,
    billing_provider: input.billing_provider,
    model_sku: modelSku,
    billing_plan_id: null,
    tariff_key: 'standard',
    usage_semantics_version: profile.usage_semantics_version,
    evidence_ref: `home://${path.basename(sourceFile)}#${seq}`,
    normalized: {
      input_uncached: cacheRead !== null ? inTok : null,
      cache_read: cacheRead,
      cache_write_by_class: cacheRead !== null ? {} : null,
      output_nonreasoning: reasoning !== null ? outTok : null,
      reasoning,
      credits_by_class: null,
      ...(cacheRead === null && inTok !== null ? { input_total_known: inTok, input_total_includes: ['input_uncached', 'cache_read'] } : {}),
      ...(reasoning === null && outTok !== null
        ? { output_total_known: outTok, output_total_includes: ['output_nonreasoning', 'reasoning'] }
        : {}),
    },
    cache_evidence_ref: null,
    batch_warm_cache: cacheRead && cacheRead > 0 ? 'possible' : 'unknown',
  };
}
