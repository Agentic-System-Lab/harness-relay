import { randomUUID } from 'node:crypto';
import { customAcpFingerprint, customAcpSlugFromName, validCustomAcpId } from '../shared/customAcp';
import {
  CUSTOM_ACP_LIMITS,
  customAcpProvider,
  type CustomAcpAuthMode,
  type CustomAcpHarnessView,
  type CustomAcpProbeReport,
} from '../shared/types';
import type { Database } from './db';

/** How long a server-verified probe token remains valid before requiring a fresh probe. */
const PROBE_TTL_MS = 10 * 60 * 1000;

interface VerifiedProbeEntry {
  fingerprint: string;
  report: CustomAcpProbeReport;
  expiresAt: number;
}

interface CustomAcpRow {
  id: string;
  name: string;
  bin: string;
  args_json: string;
  auth_mode: string;
  default_model: string;
  default_effort: string;
  probe_json: string;
  warnings_acknowledged: number;
  paused?: number;
  created_at: number;
  updated_at: number;
}

function parseArgs(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function parseProbe(raw: string): CustomAcpProbeReport {
  try {
    const parsed = JSON.parse(raw) as CustomAcpProbeReport;
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.checks)) return parsed;
  } catch {
    // fall through to safe default
  }
  return {
    verdict: 'warnings',
    checkedAt: 0,
    checks: [],
    capabilities: {
      sessionResume: false,
      loadSession: false,
      mcpHttp: false,
      imagePrompt: false,
      sandboxOk: false,
      modes: [],
      models: [],
      efforts: [],
      modelVia: 'none',
    },
  };
}

function rowToView(r: CustomAcpRow): CustomAcpHarnessView {
  const authMode: CustomAcpAuthMode = r.auth_mode === 'backend' ? 'backend' : 'own';
  return {
    id: r.id,
    provider: customAcpProvider(r.id),
    name: r.name,
    bin: r.bin,
    args: parseArgs(r.args_json),
    authMode,
    ...(r.default_model ? { defaultModel: r.default_model } : {}),
    ...(r.default_effort ? { defaultEffort: r.default_effort } : {}),
    probe: parseProbe(r.probe_json),
    warningsAcknowledged: r.warnings_acknowledged !== 0,
    ...(r.paused ? { paused: true } : {}),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/**
 * Persists user-connected custom ACP harnesses in SQLite and holds short-lived server-verified probe
 * tokens so create/update endpoints never trust client-supplied compatibility verdicts.
 */
export class CustomAcpStore {
  private verifiedProbes = new Map<string, VerifiedProbeEntry>();

  constructor(private db: Database) {}

  list(): CustomAcpHarnessView[] {
    const rows = this.db.prepare('SELECT * FROM custom_acp_harnesses ORDER BY created_at ASC, id ASC').all() as unknown as CustomAcpRow[];
    return rows.map(rowToView);
  }

  get(id: string): CustomAcpHarnessView | undefined {
    const row = this.db.prepare('SELECT * FROM custom_acp_harnesses WHERE id = ?').get(id) as unknown as CustomAcpRow | undefined;
    return row ? rowToView(row) : undefined;
  }

  has(id: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM custom_acp_harnesses WHERE id = ?').get(id));
  }

  count(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM custom_acp_harnesses').get() as { n: number };
    return row.n;
  }

  /** Allocates a unique valid slug from a requested id or display name. */
  allocateId(requestedId: string | undefined, name: string): string | undefined {
    const explicit = requestedId?.trim().toLowerCase();
    if (explicit) return validCustomAcpId(explicit) ? explicit : undefined;
    const base = customAcpSlugFromName(name);
    if (!base) return undefined;
    if (validCustomAcpId(base) && !this.has(base)) return base;
    for (let i = 2; i <= CUSTOM_ACP_LIMITS.maxHarnesses + 20; i++) {
      const suffix = `-${i}`;
      const candidate = `${base.slice(0, 40 - suffix.length)}${suffix}`;
      if (validCustomAcpId(candidate) && !this.has(candidate)) return candidate;
    }
    return undefined;
  }

  /** Records a server-executed probe result and returns a short-lived token bound to `(bin, args, authMode)`. */
  recordProbe(bin: string, args: readonly string[], authMode: CustomAcpAuthMode, report: CustomAcpProbeReport): string {
    const now = Date.now();
    for (const [key, entry] of this.verifiedProbes) {
      if (entry.expiresAt <= now) this.verifiedProbes.delete(key);
    }
    while (this.verifiedProbes.size >= 100) {
      const oldest = this.verifiedProbes.keys().next().value;
      if (!oldest) break;
      this.verifiedProbes.delete(oldest);
    }
    const probeId = randomUUID();
    this.verifiedProbes.set(probeId, {
      fingerprint: customAcpFingerprint(bin, args, authMode),
      report,
      expiresAt: now + PROBE_TTL_MS,
    });
    return probeId;
  }

  /**
   * Returns a fresh server-verified probe report only if `probeId` exists, has not expired, and matches
   * the exact `(bin, args, authMode)` tuple being saved. Returns undefined otherwise (forcing a fresh server probe).
   */
  takeVerifiedProbe(
    probeId: string | undefined,
    bin: string,
    args: readonly string[],
    authMode: CustomAcpAuthMode,
  ): CustomAcpProbeReport | undefined {
    if (!probeId) return undefined;
    const entry = this.verifiedProbes.get(probeId);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.verifiedProbes.delete(probeId);
      return undefined;
    }
    if (entry.fingerprint !== customAcpFingerprint(bin, args, authMode)) return undefined;
    return entry.report;
  }

  save(harness: Omit<CustomAcpHarnessView, 'provider'>): CustomAcpHarnessView {
    this.db
      .prepare(
        `INSERT INTO custom_acp_harnesses (
           id, name, bin, args_json, auth_mode, default_model, default_effort,
           probe_json, warnings_acknowledged, paused, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           bin = excluded.bin,
           args_json = excluded.args_json,
           auth_mode = excluded.auth_mode,
           default_model = excluded.default_model,
           default_effort = excluded.default_effort,
           probe_json = excluded.probe_json,
           warnings_acknowledged = excluded.warnings_acknowledged,
           paused = excluded.paused,
           updated_at = excluded.updated_at`,
      )
      .run(
        harness.id,
        harness.name,
        harness.bin,
        JSON.stringify(harness.args),
        harness.authMode,
        harness.defaultModel ?? '',
        harness.defaultEffort ?? '',
        JSON.stringify(harness.probe),
        harness.warningsAcknowledged ? 1 : 0,
        harness.paused ? 1 : 0,
        harness.createdAt,
        harness.updatedAt,
      );
    return this.get(harness.id)!;
  }

  remove(id: string): boolean {
    const res = this.db.prepare('DELETE FROM custom_acp_harnesses WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }
}
