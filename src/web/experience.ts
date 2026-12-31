import type { DistilledSkill, ExperienceScope, ExperienceView } from '../shared/types';
import type { Messages } from './i18n';

/*
 * Pure client helpers for Experience Distillation (Settings → Members → Lead member),
 * kept outside React components so they can be unit-tested without a DOM.
 */

/** Dispatched on `window` when Inbox or Settings changes a distilled skill or proposal. */
export const EXPERIENCE_CHANGED = 'relay:experience-changed';

export type ExperienceTab = 'pending' | 'active' | 'patterns' | 'archived' | 'runs';
export type ExperienceScopeFilter = 'all' | ExperienceScope;

export interface ExperienceCounts {
  pending: number;
  active: number;
  patterns: number;
  archived: number;
  runs: number;
}

export function isSkillPending(s: Pick<DistilledSkill, 'state' | 'proposal'>): boolean {
  return s.state === 'pending' || (s.state === 'active' && Boolean(s.proposal));
}

export function experienceCounts(view: Pick<ExperienceView, 'skills' | 'patterns' | 'dreamRuns'>): ExperienceCounts {
  let pending = 0;
  let active = 0;
  let archived = 0;
  for (const s of view.skills) {
    if (isSkillPending(s)) pending++;
    if (s.state === 'active') active++;
    if (s.state === 'archived' || s.state === 'declined') archived++;
  }
  return {
    pending,
    active,
    patterns: view.patterns.filter((p) => p.state === 'observing').length,
    archived,
    runs: view.dreamRuns.length,
  };
}

export function firstExperienceTab(counts: ExperienceCounts): ExperienceTab {
  if (counts.pending > 0) return 'pending';
  if (counts.active > 0) return 'active';
  if (counts.patterns > 0) return 'patterns';
  if (counts.archived > 0) return 'archived';
  return 'active';
}

export function experienceManaged(view: Pick<ExperienceView, 'settings' | 'skills' | 'patterns'>): boolean {
  return view.settings.enabled || view.skills.length > 0 || view.patterns.length > 0;
}

export function skillsForTab(
  skills: readonly DistilledSkill[],
  tab: ExperienceTab,
  scopeFilter: ExperienceScopeFilter = 'all',
): DistilledSkill[] {
  const byScope = (s: DistilledSkill) => scopeFilter === 'all' || s.scope === scopeFilter;
  if (tab === 'pending') return skills.filter((s) => isSkillPending(s) && byScope(s));
  if (tab === 'active') return skills.filter((s) => s.state === 'active' && byScope(s));
  if (tab === 'archived') return skills.filter((s) => (s.state === 'archived' || s.state === 'declined') && byScope(s));
  return [];
}

export function folderTail(cwd: string): string {
  const parts = cwd.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1]! : cwd;
}

export function dreamStatusLine(t: Messages, view: Pick<ExperienceView, 'dreaming' | 'lastDream'>, when: (ms: number) => string): string {
  const m = t.experience;
  if (view.dreaming) return m.dreaming;
  const last = view.lastDream;
  if (!last) return m.neverDreamed;
  if (last.error) return m.lastFailed(when(last.endedAt), last.error);
  return m.lastRun(when(last.endedAt), last.summary ?? '');
}
