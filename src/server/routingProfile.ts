import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DEFAULT_ROUTING_PREFERENCES,
  ROUTING_PROFILE_LIMITS,
  buildLeadBenchmarkDigest,
  canonicalizeRoutingProfileBody,
  effectiveRoutingMode,
  isProfileExpired,
  summarizeRoutingProfile,
  validateRoutingPreferences,
  validateRoutingProfile,
} from '../shared/routingProfile';
import type {
  LeadBenchmarkDigestResult,
  RoutingMode,
  RoutingPreferences,
  RoutingProfileData,
  RoutingProfileSummary,
} from '../shared/types';
import type { Database } from './db';
import type { PlannerContext } from './planner';

const SETTING_KEY = 'routing_profile';
const HEX64_RE = /^[0-9a-f]{64}$/;

/** Lowercase 64-hex SHA-256 digest of a canonical UTF-8 string. */
export function sha256Hex(canonical: string): string {
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/** Canonical 64-hex SHA-256 content ID for a `routing-profile/1` object (matches `profileCompiler.ts`). */
export function computeRoutingProfileId(raw: Record<string, unknown>): string {
  return sha256Hex(canonicalizeRoutingProfileBody(raw));
}

interface PersistedRoutingState {
  activeProfileId: string | null;
  preferences: RoutingPreferences;
}

interface CachedProfileEntry {
  path: string;
  mtimeMs: number;
  size: number;
  profile: RoutingProfileData;
  profileId: string;
}

export interface RoutingStatusView {
  preferences: RoutingPreferences;
  activeProfile: RoutingProfileSummary | null;
  effectiveMode: RoutingMode;
  reason?: string;
}

export interface DesignRoutingResolution {
  profile: RoutingProfileData | null;
  profileId: string | null;
  modeRequested: RoutingMode;
  modeEffective: RoutingMode;
  reason?: string;
  digestResult: LeadBenchmarkDigestResult | null;
}

/**
 * Server-side content-addressed store for `routing-profile/1` artifacts and user `RoutingPreferences`
 * (Lead Team Routing Design v1.2 §3.3).
 *
 * Security invariants:
 * - Profiles live strictly inside `<dataDir>/routing/profiles/<64-hex>.json` (never in agent workspaces).
 * - Filenames are ALWAYS derived from verified 64-hex SHA-256 hashes (never caller-supplied paths).
 * - Imports validate fully (including `profile_id` hash check) before atomic staging + rename; failed imports
 *   never mutate the active pointer and clean up any temporary file.
 * - Pointer & preferences persist in SQLite `app_settings` (`routing_profile`) with zero schema migration.
 */
export class RoutingProfileStore {
  private state: PersistedRoutingState;
  private readonly profilesDir: string;
  private readonly fallbackFile?: string;
  private cached: CachedProfileEntry | null = null;

  constructor(
    private readonly db: Database,
    dataDir: string,
    fallbackFile?: string,
  ) {
    this.profilesDir = join(dataDir, 'routing', 'profiles');
    this.fallbackFile = fallbackFile;
    this.state = this.loadState();
  }

  private loadState(): PersistedRoutingState {
    const row = this.db.prepare('SELECT value FROM app_settings WHERE key = ?').get(SETTING_KEY) as { value: string } | undefined;
    if (!row) return { activeProfileId: null, preferences: { ...DEFAULT_ROUTING_PREFERENCES } };
    try {
      const parsed = JSON.parse(row.value) as Partial<PersistedRoutingState>;
      const activeProfileId =
        typeof parsed.activeProfileId === 'string' && HEX64_RE.test(parsed.activeProfileId) ? parsed.activeProfileId : null;
      const prefCheck = validateRoutingPreferences(parsed.preferences ?? {}, DEFAULT_ROUTING_PREFERENCES);
      return {
        activeProfileId,
        preferences: prefCheck.ok ? prefCheck.preferences : { ...DEFAULT_ROUTING_PREFERENCES },
      };
    } catch {
      return { activeProfileId: null, preferences: { ...DEFAULT_ROUTING_PREFERENCES } };
    }
  }

  private saveState(): void {
    this.db
      .prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(SETTING_KEY, JSON.stringify(this.state));
  }

  private profilePath(profileId: string): string {
    if (!HEX64_RE.test(profileId)) throw new Error('Invalid profileId');
    return join(this.profilesDir, `${profileId}.json`);
  }

  preferences(): RoutingPreferences {
    return { ...this.state.preferences };
  }

  setPreferences(raw: unknown): { ok: true; preferences: RoutingPreferences } | { ok: false; error: string } {
    const checked = validateRoutingPreferences(raw, this.state.preferences);
    if (!checked.ok) return checked;
    this.state = { ...this.state, preferences: checked.preferences };
    this.saveState();
    return { ok: true, preferences: this.preferences() };
  }

  /**
   * Validate, store content-addressed (atomic UUID temp + rename), and optionally activate a `routing-profile/1`.
   * On validation failure, leaves the previously active profile pointer completely intact.
   */
  importProfile(
    raw: unknown,
    options: { activate?: boolean; rawByteLength?: number; nowMs?: number } = {},
  ): { ok: true; summary: RoutingProfileSummary; activated: boolean } | { ok: false; error: string } {
    const validated = validateRoutingProfile(raw, {
      rawByteLength: options.rawByteLength,
      hashCanonical: sha256Hex,
    });
    if (!validated.ok) return validated;

    mkdirSync(this.profilesDir, { recursive: true });
    const cleanBodyHash = computeRoutingProfileId(validated.profile as unknown as Record<string, unknown>);
    const toStore: RoutingProfileData =
      cleanBodyHash === validated.profileId ? validated.profile : { ...validated.profile, profile_id: cleanBodyHash };
    const finalId = toStore.profile_id;
    const finalPath = this.profilePath(finalId);
    if (!existsSync(finalPath)) {
      const tmpPath = `${finalPath}.tmp.${process.pid}.${randomUUID()}`;
      try {
        writeFileSync(tmpPath, JSON.stringify(toStore), 'utf8');
        renameSync(tmpPath, finalPath);
      } catch (err) {
        try {
          rmSync(tmpPath, { force: true });
        } catch {
          // best-effort cleanup
        }
        throw err;
      }
    }

    const activate = options.activate !== false;
    if (activate) {
      this.state = { ...this.state, activeProfileId: finalId };
      this.saveState();
      this.cached = null;
    }
    return {
      ok: true,
      summary: summarizeRoutingProfile(toStore, finalId, options.nowMs),
      activated: activate,
    };
  }

  /** Clear the active profile pointer (does not delete historical content-addressed files). */
  clearActiveProfile(): void {
    this.state = { ...this.state, activeProfileId: null };
    this.cached = null;
    this.saveState();
  }

  private loadValidatedFile(filePath: string, expectedId?: string): { profile: RoutingProfileData; profileId: string } | null {
    if (!existsSync(filePath)) return null;
    try {
      const st = statSync(filePath);
      if (st.size > ROUTING_PROFILE_LIMITS.maxBytes) return null;
      if (
        this.cached &&
        this.cached.path === filePath &&
        this.cached.mtimeMs === st.mtimeMs &&
        this.cached.size === st.size &&
        (!expectedId || this.cached.profileId === expectedId)
      ) {
        return { profile: this.cached.profile, profileId: this.cached.profileId };
      }
      const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
      const validated = validateRoutingProfile(parsed, { rawByteLength: st.size, hashCanonical: sha256Hex });
      if (!validated.ok) return null;
      if (expectedId && validated.profileId !== expectedId) return null;
      this.cached = {
        path: filePath,
        mtimeMs: st.mtimeMs,
        size: st.size,
        profile: validated.profile,
        profileId: validated.profileId,
      };
      return { profile: validated.profile, profileId: validated.profileId };
    } catch {
      return null;
    }
  }

  /** Load and re-validate the active profile (from content-addressed store, or read-only `RELAY_ROUTING_PROFILE` fallback). */
  activeProfile(): { profile: RoutingProfileData; profileId: string } | null {
    if (this.state.activeProfileId) {
      const p = this.profilePath(this.state.activeProfileId);
      return this.loadValidatedFile(p, this.state.activeProfileId);
    }

    if (this.fallbackFile) {
      return this.loadValidatedFile(this.fallbackFile);
    }

    return null;
  }

  /** Public status view for `GET /api/routing-profile`. */
  status(nowMs = Date.now()): RoutingStatusView {
    const prefs = this.preferences();
    const active = this.activeProfile();
    const expired = active ? isProfileExpired(active.profile, nowMs) : false;
    const eff = effectiveRoutingMode({
      requested: prefs.mode,
      hasProfile: Boolean(active),
      expired,
      digestFitsBudget: true,
    });
    return {
      preferences: prefs,
      activeProfile: active ? summarizeRoutingProfile(active.profile, active.profileId, nowMs) : null,
      effectiveMode: eff.mode,
      ...(eff.reason ? { reason: eff.reason } : {}),
    };
  }

  /**
   * Resolve active profile + deterministic LeadDigest for one `Orchestrator.designTeam()` call.
   * Performs zero CLI/network probes (reuses the live `PlannerContext` already collected by `designTeam()`).
   */
  resolveForDesign(ctx: Pick<PlannerContext, 'available' | 'catalog'>, nowMs = Date.now()): DesignRoutingResolution {
    const prefs = this.preferences();
    if (prefs.mode === 'off') {
      return { profile: null, profileId: null, modeRequested: 'off', modeEffective: 'off', digestResult: null };
    }
    const active = this.activeProfile();
    if (!active) {
      return {
        profile: null,
        profileId: null,
        modeRequested: prefs.mode,
        modeEffective: 'off',
        reason: 'no_profile',
        digestResult: null,
      };
    }
    const expired = isProfileExpired(active.profile, nowMs);
    if (expired) {
      return {
        profile: active.profile,
        profileId: active.profileId,
        modeRequested: prefs.mode,
        modeEffective: 'off',
        reason: 'profile_expired',
        digestResult: null,
      };
    }
    const digestResult = buildLeadBenchmarkDigest({
      profile: active.profile,
      profileId: active.profileId,
      available: ctx.available,
      catalog: ctx.catalog,
      preferences: prefs,
      nowMs,
    });
    const eff = effectiveRoutingMode({
      requested: prefs.mode,
      hasProfile: true,
      expired: false,
      digestFitsBudget: digestResult.fitsBudget,
    });
    return {
      profile: active.profile,
      profileId: active.profileId,
      modeRequested: prefs.mode,
      modeEffective: eff.mode,
      ...(eff.reason ? { reason: eff.reason } : {}),
      digestResult: eff.mode === 'off' ? null : digestResult,
    };
  }
}
