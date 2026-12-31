import {
  COACHING_NUDGE_KINDS,
  type CoachingNudgeKind,
  type CoachingPlaybookId,
  type CoachingStageId,
  type FirstRunSpotlightStep,
} from '../shared/types';
import { hashFor, sectionId, settingsHref, type SettingsSection } from './route';

/*
 * Client-side persistence and navigation helpers for AI collaboration coaching
 * (`src/shared/coaching.ts`, `CoachingCard.tsx`, `NewChat.tsx`, `FocusDigest.tsx`).
 * Pure plain-module helpers so they can be unit tested without a DOM.
 */

export const COACHING_HOME_DISMISSED_KEY = 'relay:coaching-home-dismissed';
export const COACHING_DISMISSED_NUDGES_KEY = 'relay:coaching-dismissed-nudges';
export const FIRST_RUN_SPOTLIGHT_DISMISSED_KEY = 'relay:first-run-spotlight-dismissed';

/** Whether the user skipped the guided first-run spotlight overlay in this browser. */
export function readSpotlightDismissed(): boolean {
  try {
    return localStorage.getItem(FIRST_RUN_SPOTLIGHT_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function dismissSpotlight(): void {
  try {
    localStorage.setItem(FIRST_RUN_SPOTLIGHT_DISMISSED_KEY, '1');
  } catch {
    /* storage unavailable */
  }
}

export function resetSpotlightDismissed(): void {
  try {
    localStorage.removeItem(FIRST_RUN_SPOTLIGHT_DISMISSED_KEY);
  } catch {
    /* storage unavailable */
  }
}

/** Whether the user dismissed the 4-stage collaboration card on the Home page in this browser. */
export function readHomeCoachingDismissed(): boolean {
  try {
    return localStorage.getItem(COACHING_HOME_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function dismissHomeCoaching(): void {
  try {
    localStorage.setItem(COACHING_HOME_DISMISSED_KEY, '1');
  } catch {
    /* storage unavailable */
  }
}

export function resetHomeCoachingDismissed(): void {
  try {
    localStorage.removeItem(COACHING_HOME_DISMISSED_KEY);
  } catch {
    /* storage unavailable */
  }
}

/** Set of coaching nudge kinds the user dismissed in this browser. */
export function readDismissedNudges(): Set<CoachingNudgeKind> {
  const out = new Set<CoachingNudgeKind>();
  try {
    const raw = localStorage.getItem(COACHING_DISMISSED_NUDGES_KEY);
    if (!raw) return out;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return out;
    for (const item of parsed) {
      if (typeof item === 'string' && (COACHING_NUDGE_KINDS as readonly string[]).includes(item)) {
        out.add(item as CoachingNudgeKind);
      }
    }
  } catch {
    /* storage unavailable or malformed */
  }
  return out;
}

export function dismissCoachingNudge(kind: CoachingNudgeKind): Set<CoachingNudgeKind> {
  const next = readDismissedNudges();
  next.add(kind);
  try {
    localStorage.setItem(COACHING_DISMISSED_NUDGES_KEY, JSON.stringify([...next]));
  } catch {
    /* storage unavailable */
  }
  return next;
}

export type CoachingStageAction = { kind: 'playbook'; playbook: CoachingPlaybookId } | { kind: 'project' };

/** Recommended hands-on starter action for each of the four behavioral milestones. */
export function actionForCoachingStage(stage: CoachingStageId): CoachingStageAction {
  switch (stage) {
    case 'delegate':
      return { kind: 'playbook', playbook: 'brief-review' };
    case 'orchestrate':
      return { kind: 'playbook', playbook: 'compare-options' };
    case 'trust':
      return { kind: 'playbook', playbook: 'live-prototype' };
    case 'compound':
      return { kind: 'project' };
  }
}

export interface CoachingNudgeTarget {
  href?: string;
  openTour?: 'mindset';
  /** Playbook to launch in New Chat when the user clicks the nudge action. */
  playbook?: CoachingPlaybookId;
  /** Visual UI micro-animation shown directly inside the tip strip when no single route applies. */
  art?: CoachingNudgeKind;
}

/** Destination for a just-in-time workflow coaching nudge's one-click action. */
export function targetForCoachingNudge(kind: CoachingNudgeKind): CoachingNudgeTarget {
  switch (kind) {
    case 'try-folder':
      return { href: settingsHref('cwd') };
    case 'try-team-review':
      return { playbook: 'brief-review', href: hashFor({ page: 'new' }) };
    case 'split-project':
      return { href: hashFor({ page: 'newProject' }) };
    case 'save-memory':
      return { href: settingsHref('lead') };
    case 'automate-repeat':
      return { href: hashFor({ page: 'schedule' }) };
    case 'try-branch':
      return { art: 'try-branch' };
  }
}

/**
 * Primary DOM selector illuminated by the first-run spotlight overlay for each step.
 * When a user drills into a specific provider/backend card in Settings to connect a member,
 * the spotlight smoothly follows that card so they can sign in, install, or save a key directly.
 */
export function spotlightTargetSelector(step: FirstRunSpotlightStep, settingsSection?: SettingsSection): string {
  switch (step) {
    case 'home-add-member':
    case 'home-start-chat':
      return '.home-split';
    case 'settings-connect-member': {
      if (settingsSection && settingsSection !== 'members' && settingsSection !== 'overview') {
        return `#${sectionId(settingsSection)}`;
      }
      return '.settings-panels';
    }
    case 'settings-start-chat':
      return '.overview-next-step a.primary';
    case 'new-chat-ask':
      return '.first-task';
  }
}
