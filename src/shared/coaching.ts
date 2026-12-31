import {
  COACHING_NUDGE_KINDS,
  COACHING_PLAYBOOK_IDS,
  COACHING_STAGES,
  SPOTLIGHT_STEPS,
  type CoachingNudgeKind,
  type CoachingPlaybookId,
  type CoachingSignals,
  type CoachingSnapshot,
  type CoachingStageId,
  type CoachingStageStatus,
  type FirstRunSpotlightStep,
} from './types';
import { designClarifyAllowed } from './designClarify';

/*
 * AI collaboration coaching & mindset progression (`bend/coaching.bend`).
 * Pure deterministic helpers shared by the server (`GET /api/coaching`, `planner.ts`,
 * `workspaceAsk.ts`) and the web client (`Home.tsx`, `NewChat.tsx`, `FocusDigest.tsx`,
 * `Onboarding.tsx`).
 */

/** Minimum completed text-only chats (no attachments or file changes) before suggesting files/folders. */
export const COACHING_TRY_FOLDER_MIN_CHATS = 2;
/** Minimum completed single-member unreviewed chats before suggesting multi-role collaboration or Lead review. */
export const COACHING_TRY_TEAM_REVIEW_MIN_CHATS = 2;
/** Minimum user turns in a standalone chat before suggesting splitting into a multi-task project. */
export const COACHING_SPLIT_PROJECT_MIN_TURNS = 8;
/** Minimum completed chats before suggesting reviewing/pinning auto-saved long-term memories. */
export const COACHING_SAVE_MEMORY_MIN_CHATS = 3;
/** Minimum completed chats before suggesting automating repeating work. */
export const COACHING_AUTOMATE_MIN_CHATS = 4;
/** Minimum completed chats before suggesting branching or private side follow-ups. */
export const COACHING_TRY_BRANCH_MIN_CHATS = 3;

export function isCoachingStage(value: unknown): value is CoachingStageId {
  return typeof value === 'string' && (COACHING_STAGES as readonly string[]).includes(value);
}

export function isCoachingNudge(value: unknown): value is CoachingNudgeKind {
  return typeof value === 'string' && (COACHING_NUDGE_KINDS as readonly string[]).includes(value);
}

export function isCoachingPlaybook(value: unknown): value is CoachingPlaybookId {
  return typeof value === 'string' && (COACHING_PLAYBOOK_IDS as readonly string[]).includes(value);
}

export function isSpotlightStep(value: unknown): value is FirstRunSpotlightStep {
  return typeof value === 'string' && (SPOTLIGHT_STEPS as readonly string[]).includes(value);
}

export type FirstRunSpotlightRoute = 'home' | 'settings' | 'new' | 'other';

/**
 * Resolves the active first-run spotlight step guiding a brand-new user step-by-step from
 * connecting their first member to starting and sending their very first conversation.
 * Strictly disabled once the first conversation exists (`!firstRunSteps`), when coaching mode
 * is off, when explicitly skipped (`dismissed`), while another modal is open, or before provider
 * readiness has loaded. Mirrors `first_run_spotlight_step` in `bend/coaching.bend`.
 */
export function firstRunSpotlightStep(p: {
  coachingMode: boolean;
  firstRunSteps: boolean;
  providersLoaded: boolean;
  hasReadyMember: boolean;
  membersConfirmed?: boolean;
  dismissed: boolean;
  modalOpen: boolean;
  route: FirstRunSpotlightRoute;
}): FirstRunSpotlightStep | null {
  if (!p.coachingMode || !p.firstRunSteps || !p.providersLoaded || p.dismissed || p.modalOpen) return null;
  if (!p.hasReadyMember) {
    return p.route === 'settings' ? 'settings-connect-member' : 'home-add-member';
  }
  if (p.route === 'settings' && !p.membersConfirmed) {
    return 'settings-connect-member';
  }
  if (p.route === 'new') return 'new-chat-ask';
  if (p.route === 'settings') return 'settings-start-chat';
  return 'home-start-chat';
}

/** Maps a spotlight step to its user-facing 1–3 progress step number. */
export function spotlightStepNumber(step: FirstRunSpotlightStep): 1 | 2 | 3 {
  if (step === 'home-add-member' || step === 'settings-connect-member') return 1;
  if (step === 'settings-start-chat' || step === 'home-start-chat') return 2;
  return 3;
}

/**
 * Evaluates the 4 behavioral collaboration milestones from real SQLite activity signals:
 * 1. `delegate`: attached a file/image or produced tracked file changes (briefing with real context)
 * 2. `orchestrate`: worked with 2+ members or completed a lead review (delegation & review)
 * 3. `trust`: produced tracked file changes, branched a reply, or asked a private side follow-up
 * 4. `compound`: wrote or pinned a Long-term memory rule, saved a custom team template, created an automation, or started a multi-task project
 * Mirrors `evaluate_stage_*` in `bend/coaching.bend`.
 */
export function evaluateCoachingStages(signals: CoachingSignals): CoachingStageStatus[] {
  const delegate = signals.chatsWithAttachments > 0 || signals.repliesWithFileChanges > 0;
  const orchestrate = signals.multiMemberChats > 0 || signals.reviewedChats > 0;
  const trust = signals.repliesWithFileChanges > 0 || signals.branchedChats > 0 || signals.sideFollowUpCount > 0;
  const compound = signals.userMemoryCount > 0 || signals.customTemplateCount > 0 || signals.scheduleCount > 0 || signals.projectCount > 0;
  return [
    { id: 'delegate', done: delegate },
    { id: 'orchestrate', done: orchestrate },
    { id: 'trust', done: trust },
    { id: 'compound', done: compound },
  ];
}

/** First incomplete stage in progression order, or `null` when all four stages are complete. */
export function nextCoachingStage(stages: readonly CoachingStageStatus[]): CoachingStageId | null {
  for (const stage of stages) {
    if (!stage.done) return stage.id;
  }
  return null;
}

/**
 * Selects at most ONE highest-leverage just-in-time workflow nudge, in strict priority order:
 *   `try-folder` > `try-team-review` > `split-project` > `save-memory` > `automate-repeat` > `try-branch`
 *
 * Returns `null` whenever coaching mode is off, a run is active, a pending decision/answer needs
 * the user's attention, or every eligible nudge has been dismissed.
 * Mirrors `select_coaching_nudge` in `bend/coaching.bend`.
 */
export function selectCoachingNudge(p: {
  enabled: boolean;
  running: boolean;
  hasPendingNeed: boolean;
  signals: CoachingSignals;
  dismissed?: ReadonlySet<CoachingNudgeKind>;
  conversationUserTurns?: number;
  conversationInProject?: boolean;
}): CoachingNudgeKind | null {
  if (!p.enabled || p.running || p.hasPendingNeed) return null;
  const dismissed = p.dismissed;
  const s = p.signals;
  const userTurns = p.conversationUserTurns ?? s.currentChatUserTurns ?? 0;
  const inProject = p.conversationInProject ?? s.currentChatInProject ?? false;
  const scopedChat =
    p.conversationUserTurns !== undefined ||
    p.conversationInProject !== undefined ||
    s.currentChatUserTurns !== undefined ||
    s.currentChatInProject !== undefined;
  const splitEligible = scopedChat ? userTurns >= COACHING_SPLIT_PROJECT_MIN_TURNS && !inProject : s.longStandaloneChats > 0;

  if (
    s.completedChats >= COACHING_TRY_FOLDER_MIN_CHATS &&
    s.repliesWithFileChanges === 0 &&
    s.chatsWithAttachments === 0 &&
    !dismissed?.has('try-folder')
  ) {
    return 'try-folder';
  }
  if (
    s.completedChats >= COACHING_TRY_TEAM_REVIEW_MIN_CHATS &&
    s.multiMemberChats === 0 &&
    s.reviewedChats === 0 &&
    !dismissed?.has('try-team-review')
  ) {
    return 'try-team-review';
  }
  if (splitEligible && !dismissed?.has('split-project')) {
    return 'split-project';
  }
  if (
    s.completedChats >= COACHING_SAVE_MEMORY_MIN_CHATS &&
    s.memoryCount > 0 &&
    s.userMemoryCount === 0 &&
    !dismissed?.has('save-memory')
  ) {
    return 'save-memory';
  }
  if (s.completedChats >= COACHING_AUTOMATE_MIN_CHATS && s.scheduleCount === 0 && !dismissed?.has('automate-repeat')) {
    return 'automate-repeat';
  }
  if (
    s.completedChats >= COACHING_TRY_BRANCH_MIN_CHATS &&
    s.branchedChats === 0 &&
    s.sideFollowUpCount === 0 &&
    !dismissed?.has('try-branch')
  ) {
    return 'try-branch';
  }
  return null;
}

/**
 * Whether the 4-stage coaching milestone card is shown on the Home page:
 * only while coaching mode is on, at least one member is ready, not all 4 stages are complete,
 * and the user has not dismissed the card. Mirrors `coaching_home_card_visible` in `bend/coaching.bend`.
 */
export function coachingHomeCardVisible(p: {
  enabled: boolean;
  hasReadyMember: boolean;
  completedCount: number;
  dismissed: boolean;
}): boolean {
  return p.enabled && p.hasReadyMember && p.completedCount < COACHING_STAGES.length && !p.dismissed;
}

/**
 * Whether the Lead Brief Coach guidance is active during Auto Team design:
 * strictly subordinate to `designClarifyAllowed` — never activates when coaching is off, for
 * scheduled/unattended runs, after explicit skip, or once the clarification cap is reached.
 * Mirrors `brief_coach_active` in `bend/coaching.bend`.
 */
export function coachingBriefCoachActive(p: {
  coachingMode: boolean;
  allowClarify: boolean;
  isSchedule: boolean;
  unattended: boolean;
  noClarify: boolean;
  priorClarifyCount: number;
}): boolean {
  if (!p.coachingMode || !p.allowClarify) return false;
  return designClarifyAllowed({
    isSchedule: p.isSchedule,
    unattended: p.unattended,
    noClarify: p.noClarify,
    priorClarifyCount: p.priorClarifyCount,
  });
}

/**
 * Whether a quiet workflow coaching tip may appear at the bottom of FocusDigest:
 * only when coaching mode is on, the team is idle, nothing urgent needs the user,
 * not on a shared page, and a non-dismissed nudge applies.
 * Mirrors `focus_coaching_tip_visible` in `bend/coaching.bend`.
 */
export function coachingFocusTipVisible(p: {
  enabled: boolean;
  running: boolean;
  hasPendingNeed: boolean;
  isSharePage: boolean;
  nudge: CoachingNudgeKind | null;
}): boolean {
  return p.enabled && !p.running && !p.hasPendingNeed && !p.isSharePage && p.nudge !== null;
}

/** Builds a complete `CoachingSnapshot` for `GET /api/coaching` and Ask Lead context. */
export function buildCoachingSnapshot(enabled: boolean, signals: CoachingSignals): CoachingSnapshot {
  const stages = evaluateCoachingStages(signals);
  const completedCount = stages.filter((s) => s.done).length;
  const nextStage = nextCoachingStage(stages);
  const recommendedNudge = selectCoachingNudge({
    enabled,
    running: false,
    hasPendingNeed: false,
    signals,
  });
  return {
    enabled,
    stages,
    completedCount,
    nextStage,
    recommendedNudge,
    signals,
  };
}
