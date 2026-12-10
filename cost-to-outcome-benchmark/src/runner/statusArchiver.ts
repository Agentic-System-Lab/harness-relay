/**
 * Official Provider Status Page Archiver (Spec v1.1 §4.2.1 B(a), Runner Architecture §5).
 *
 * Archives raw status-page JSON responses into the Content-Addressable Store (`cas/sha256/...`)
 * with immutable SHA-256 hashes and parses them into `StatusPageIncident[]` directly consumable
 * by `classifyExecutionError()`.
 */

import type { ContentAddressableStore } from '../store/cas.ts';
import type { StatusPageIncident } from './infraClassifier.ts';

export interface StatusPageSource {
  billing_provider: string;
  url: string;
  format?: 'statuspage_v2' | 'generic_json';
}

export const DEFAULT_STATUS_PAGE_SOURCES: readonly StatusPageSource[] = [
  { billing_provider: 'anthropic', url: 'https://status.anthropic.com/api/v2/incidents.json', format: 'statuspage_v2' },
  { billing_provider: 'openai', url: 'https://status.openai.com/api/v2/incidents.json', format: 'statuspage_v2' },
  { billing_provider: 'github', url: 'https://www.githubstatus.com/api/v2/incidents.json', format: 'statuspage_v2' },
];

export interface ArchivedStatusSnapshot {
  billing_provider: string;
  source_url: string;
  fetched_at: string;
  archive_ref: string;
  incidents: StatusPageIncident[];
}

const OUTAGE_OR_OVERLOAD_PATTERNS = [
  /\boutage\b/i,
  /\boverloaded?\b/i,
  /\bdegraded\b/i,
  /\belevated\s+error/i,
  /\bservice\s+disruption\b/i,
  /\bcapacity\b/i,
  /\bapi\s+errors?\b/i,
  /\bincreased\s+error/i,
  /\b5xx\b/i,
  /\bpartial\s+outage\b/i,
  /\bmajor\s+outage\b/i,
];

const OUTAGE_IMPACTS = new Set(['major', 'critical']);

export function isOutageOrOverloadScope(scopeText: string, impact?: string | null): boolean {
  if (impact && OUTAGE_IMPACTS.has(impact.toLowerCase())) {
    return true;
  }
  return OUTAGE_OR_OVERLOAD_PATTERNS.some((re) => re.test(scopeText));
}

interface RawStatuspageIncident {
  id?: string;
  name?: string;
  status?: string;
  impact?: string;
  started_at?: string;
  created_at?: string;
  resolved_at?: string | null;
  components?: Array<{ name?: string; status?: string }>;
  incident_updates?: Array<{ body?: string; status?: string }>;
}

/**
 * Parse an Atlassian Statuspage v2 JSON payload (or generic `{ incidents: [...] }` payload)
 * into Spec §4.2.1 `StatusPageIncident[]` records referencing the CAS archive hash.
 */
export function parseStatusPageIncidents(billingProvider: string, payload: unknown, archiveRef: string): StatusPageIncident[] {
  if (!payload || typeof payload !== 'object') return [];
  const obj = payload as Record<string, unknown>;
  const rawList = Array.isArray(obj.incidents)
    ? (obj.incidents as RawStatuspageIncident[])
    : Array.isArray(payload)
      ? (payload as RawStatuspageIncident[])
      : [];

  const incidents: StatusPageIncident[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : null;
    const startedAt = item.started_at ?? item.created_at;
    if (!id || typeof startedAt !== 'string' || Number.isNaN(Date.parse(startedAt))) continue;

    const componentNames = (item.components ?? []).map((c) => c.name).filter((n): n is string => Boolean(n));
    const latestUpdate = item.incident_updates?.[0]?.body ?? '';
    const scopeParts = [item.name ?? '', componentNames.join(', '), latestUpdate].filter(Boolean);
    const scopeText = scopeParts.join(' — ');
    const componentOutage = (item.components ?? []).some(
      (c) => c.status === 'major_outage' || c.status === 'partial_outage' || c.status === 'degraded_performance',
    );
    const isOutage = componentOutage || isOutageOrOverloadScope(scopeText, item.impact ?? null);

    incidents.push({
      incident_id: id,
      billing_provider: billingProvider,
      scope_text: scopeText || id,
      is_outage_or_overload: isOutage,
      started_at: startedAt,
      ended_at: typeof item.resolved_at === 'string' && item.resolved_at.trim() ? item.resolved_at : null,
      archive_ref: archiveRef,
    });
  }
  return incidents;
}

export class StatusPageArchiver {
  private readonly cas: ContentAddressableStore;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly snapshots: ArchivedStatusSnapshot[] = [];

  constructor(
    cas: ContentAddressableStore,
    options: {
      fetchImpl?: typeof fetch;
      timeoutMs?: number;
    } = {},
  ) {
    this.cas = cas;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  /** Archive a raw JSON payload already fetched or loaded offline (deterministic, zero network). */
  archivePayload(billingProvider: string, sourceUrl: string, rawJson: string | Record<string, unknown>): ArchivedStatusSnapshot {
    const fetchedAt = new Date().toISOString();
    const body = typeof rawJson === 'string' ? rawJson : JSON.stringify(rawJson, null, 2);
    const parsed = typeof rawJson === 'string' ? (JSON.parse(rawJson) as unknown) : rawJson;
    const archive = this.cas.putJson({
      schema_version: 'status-page-archive/1',
      billing_provider: billingProvider,
      source_url: sourceUrl,
      fetched_at: fetchedAt,
      raw_payload: parsed,
      raw_bytes_length: Buffer.byteLength(body, 'utf8'),
    });
    const incidents = parseStatusPageIncidents(billingProvider, parsed, archive.ref);
    const snap: ArchivedStatusSnapshot = {
      billing_provider: billingProvider,
      source_url: sourceUrl,
      fetched_at: fetchedAt,
      archive_ref: archive.ref,
      incidents,
    };
    this.snapshots.push(snap);
    return snap;
  }

  /** Fetch and archive a single status page source over HTTP(S). */
  async fetchAndArchive(source: StatusPageSource): Promise<ArchivedStatusSnapshot> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(source.url, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`Status page fetch failed for ${source.billing_provider} (${source.url}): HTTP ${res.status}`);
      }
      const text = await res.text();
      return this.archivePayload(source.billing_provider, source.url, text);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Fetch all sources, continuing even if one source fails and returning per-source outcomes. */
  async fetchAll(
    sources: readonly StatusPageSource[] = DEFAULT_STATUS_PAGE_SOURCES,
  ): Promise<{ archived: ArchivedStatusSnapshot[]; errors: Array<{ billing_provider: string; error: string }> }> {
    const archived: ArchivedStatusSnapshot[] = [];
    const errors: Array<{ billing_provider: string; error: string }> = [];
    for (const src of sources) {
      try {
        archived.push(await this.fetchAndArchive(src));
      } catch (err) {
        errors.push({
          billing_provider: src.billing_provider,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return { archived, errors };
  }

  /** All deduplicated incidents archived so far, ready to pass to `classifyExecutionError()`. */
  allIncidents(): StatusPageIncident[] {
    const byKey = new Map<string, StatusPageIncident>();
    for (const snap of this.snapshots) {
      for (const inc of snap.incidents) {
        byKey.set(`${inc.billing_provider}:${inc.incident_id}`, inc);
      }
    }
    return [...byKey.values()];
  }

  listSnapshots(): ArchivedStatusSnapshot[] {
    return [...this.snapshots];
  }
}
