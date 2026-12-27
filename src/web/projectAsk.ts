import { projectAskSeenAdvances } from '../shared/projectAsk';
import type { ProjectAskScenario } from '../shared/types';
import type { Messages } from './i18n';

/** Browser-local map of `{ [projectGroupId]: lastSeenAskUpdatedAt }` so unread badges survive page reloads. */
export const PROJECT_ASK_SEEN_KEY = 'relay:project-ask-seen';
const MAX_STORED_PROJECTS = 200;

/** Parses stored JSON seen timestamps safely, ignoring corrupt or non-positive entries. */
export function parseProjectAskSeen(raw: string | null): Record<string, number> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

/** Monotonically advances the stored seen timestamp for one project and trims oldest entries if bounded cap exceeded. */
export function markProjectAskSeenValue(
  current: Readonly<Record<string, number>>,
  groupId: string,
  updatedAt: number,
): Record<string, number> {
  const prev = current[groupId] ?? 0;
  if (!projectAskSeenAdvances(updatedAt, prev)) return { ...current };
  const next: Record<string, number> = { ...current, [groupId]: updatedAt };
  const entries = Object.entries(next);
  if (entries.length > MAX_STORED_PROJECTS) {
    entries.sort((a, b) => b[1] - a[1]);
    return Object.fromEntries(entries.slice(0, MAX_STORED_PROJECTS));
  }
  return next;
}

export function readProjectAskSeen(groupId: string): number {
  try {
    return parseProjectAskSeen(localStorage.getItem(PROJECT_ASK_SEEN_KEY))[groupId] ?? 0;
  } catch {
    return 0;
  }
}

export function writeProjectAskSeen(groupId: string, updatedAt: number): number {
  try {
    const current = parseProjectAskSeen(localStorage.getItem(PROJECT_ASK_SEEN_KEY));
    const prev = current[groupId] ?? 0;
    if (!projectAskSeenAdvances(updatedAt, prev)) return prev;
    const next = markProjectAskSeenValue(current, groupId, updatedAt);
    localStorage.setItem(PROJECT_ASK_SEEN_KEY, JSON.stringify(next));
    return updatedAt;
  } catch {
    return updatedAt;
  }
}

export interface ProjectAskStarter {
  label: string;
  prompt: string;
}

/** Returns the 3 context-aware starter chips for the project's current scenario. */
export function projectAskStarters(scenario: ProjectAskScenario, k: Messages['taskGroup']['askProject']): readonly ProjectAskStarter[] {
  return k.starters[scenario];
}

/** Builds a concise, context-rich read-only diagnosis prompt for Project Progress blockers/stalls. */
export function buildProjectDiagnosePrompt(
  opts: {
    blockedCards: number;
    stalledTasks: readonly string[];
    failedTasks: readonly string[];
    attentionTasks: number;
  },
  k: Messages['taskGroup']['askProject'],
): string {
  return k.diagnosePrompt(opts);
}

/** Builds a concise, context-rich read-only prioritization prompt for For me to handle items. */
export function buildProjectPrioritizePrompt(pendingCount: number, k: Messages['taskGroup']['askProject']): string {
  return k.prioritizePrompt(pendingCount);
}
