import { describe, expect, it, vi } from 'vitest';
import {
  buildCoachingSnapshot,
  coachingBriefCoachActive,
  coachingFocusTipVisible,
  coachingHomeCardVisible,
  coachingNewChatPlaybooksVisible,
  evaluateCoachingStages,
  firstRunSpotlightStep,
  isCoachingNudge,
  isCoachingPlaybook,
  isCoachingStage,
  isCoherentMultiStepChat,
  isSpotlightStep,
  nextCoachingStage,
  selectCoachingNudge,
  splitProjectEligible,
  spotlightStepNumber,
} from '../src/shared/coaching';
import {
  actionForCoachingStage,
  dismissCoachingNudge,
  dismissHomeCoaching,
  dismissSpotlight,
  readDismissedNudges,
  readHomeCoachingDismissed,
  readSpotlightDismissed,
  resetHomeCoachingDismissed,
  resetSpotlightDismissed,
  spotlightTargetSelector,
  targetForCoachingNudge,
} from '../src/web/coaching';
import { readConfig } from '../src/server/config';
import { openDatabase } from '../src/server/db';
import { Hub } from '../src/server/hub';
import { Store } from '../src/server/store';
import { SettingsStore } from '../src/server/settings';
import { createApp } from '../src/server/app';
import { Orchestrator } from '../src/server/orchestrator';
import { ProviderService } from '../src/server/providers';
import { buildPlannerPrompt } from '../src/server/planner';
import { buildWorkspaceAskPrompt, decideWorkspaceAsk, sanitizeWorkspaceAskDraft, workspaceAskContext } from '../src/server/workspaceAsk';
import { settingsEntries } from '../src/web/settingsSearch';
import { en } from '../src/web/locales/en';
import { zhTW } from '../src/web/locales/zh-TW';
import type { CoachingSignals, CoachingSnapshot } from '../src/shared/types';

function zeroSignals(): CoachingSignals {
  return {
    completedChats: 0,
    editableCompletedChats: 0,
    chatsWithAttachments: 0,
    repliesWithFileChanges: 0,
    multiMemberChats: 0,
    reviewedChats: 0,
    branchedChats: 0,
    sideFollowUpCount: 0,
    longStandaloneChats: 0,
    memoryCount: 0,
    userMemoryCount: 0,
    customTemplateCount: 0,
    scheduleCount: 0,
    projectCount: 0,
  };
}

describe('AI collaboration coaching & mindset progression', () => {
  it('validates stage, nudge, and playbook identifiers', () => {
    expect(isCoachingStage('delegate')).toBe(true);
    expect(isCoachingStage('compound')).toBe(true);
    expect(isCoachingStage('unknown')).toBe(false);
    expect(isCoachingNudge('try-folder')).toBe(true);
    expect(isCoachingNudge('try-team-review')).toBe(true);
    expect(isCoachingNudge('nope')).toBe(false);
    expect(isCoachingPlaybook('ask-first')).toBe(true);
    expect(isCoachingPlaybook('brief-review')).toBe(true);
    expect(isCoachingPlaybook('invalid')).toBe(false);
  });

  it('evaluates 4 behavioral milestones and computes nextStage accurately', () => {
    const empty = evaluateCoachingStages(zeroSignals());
    expect(empty.every((s) => !s.done)).toBe(true);
    expect(nextCoachingStage(empty)).toBe('delegate');

    // A plain-text chat in the default editable folder with agent auto-saved memory must NOT falsely check off Stages 1, 3, or 4
    const plainEditable = evaluateCoachingStages({
      ...zeroSignals(),
      completedChats: 2,
      editableCompletedChats: 2,
      memoryCount: 2,
    });
    expect(plainEditable.every((s) => !s.done)).toBe(true);

    const s1 = evaluateCoachingStages({ ...zeroSignals(), chatsWithAttachments: 1 });
    expect(s1.find((s) => s.id === 'delegate')?.done).toBe(true);
    expect(s1.find((s) => s.id === 'trust')?.done).toBe(false);
    expect(nextCoachingStage(s1)).toBe('orchestrate');

    const s2 = evaluateCoachingStages({ ...zeroSignals(), chatsWithAttachments: 1, multiMemberChats: 1 });
    expect(nextCoachingStage(s2)).toBe('trust');

    const s3 = evaluateCoachingStages({
      ...zeroSignals(),
      chatsWithAttachments: 1,
      reviewedChats: 1,
      branchedChats: 1,
    });
    expect(nextCoachingStage(s3)).toBe('compound');

    const all = evaluateCoachingStages({
      ...zeroSignals(),
      repliesWithFileChanges: 1,
      multiMemberChats: 1,
      sideFollowUpCount: 1,
      memoryCount: 1,
      userMemoryCount: 1,
    });
    expect(all.every((s) => s.done)).toBe(true);
    expect(nextCoachingStage(all)).toBeNull();
  });

  it('enforces priority order, dismissal, and suppression rules for workflow nudges', () => {
    const fullSignals: CoachingSignals = {
      ...zeroSignals(),
      completedChats: 5,
      editableCompletedChats: 5,
      longStandaloneChats: 1,
      memoryCount: 2,
      userMemoryCount: 0,
    };
    expect(selectCoachingNudge({ enabled: true, running: false, hasPendingNeed: false, signals: fullSignals })).toBe('try-folder');

    // Never interrupts active run, pending decision, or disabled mode
    expect(selectCoachingNudge({ enabled: false, running: false, hasPendingNeed: false, signals: fullSignals })).toBeNull();
    expect(selectCoachingNudge({ enabled: true, running: true, hasPendingNeed: false, signals: fullSignals })).toBeNull();
    expect(selectCoachingNudge({ enabled: true, running: false, hasPendingNeed: true, signals: fullSignals })).toBeNull();

    // Respects priority chain as each higher-priority nudge is dismissed
    expect(
      selectCoachingNudge({
        enabled: true,
        running: false,
        hasPendingNeed: false,
        signals: fullSignals,
        dismissed: new Set(['try-folder']),
      }),
    ).toBe('try-team-review');
    expect(
      selectCoachingNudge({
        enabled: true,
        running: false,
        hasPendingNeed: false,
        signals: fullSignals,
        dismissed: new Set(['try-folder', 'try-team-review']),
      }),
    ).toBe('split-project');
    expect(
      selectCoachingNudge({
        enabled: true,
        running: false,
        hasPendingNeed: false,
        signals: fullSignals,
        dismissed: new Set(['try-folder', 'try-team-review', 'split-project']),
      }),
    ).toBe('save-memory');
    // When no memories have been auto-saved yet (memoryCount === 0), save-memory does not fire
    expect(
      selectCoachingNudge({
        enabled: true,
        running: false,
        hasPendingNeed: false,
        signals: { ...fullSignals, memoryCount: 0 },
        dismissed: new Set(['try-folder', 'try-team-review', 'split-project']),
      }),
    ).toBe('automate-repeat');
    expect(
      selectCoachingNudge({
        enabled: true,
        running: false,
        hasPendingNeed: false,
        signals: fullSignals,
        dismissed: new Set(['try-folder', 'try-team-review', 'split-project', 'save-memory']),
      }),
    ).toBe('automate-repeat');
    expect(
      selectCoachingNudge({
        enabled: true,
        running: false,
        hasPendingNeed: false,
        signals: fullSignals,
        dismissed: new Set(['try-folder', 'try-team-review', 'split-project', 'save-memory', 'automate-repeat']),
      }),
    ).toBe('try-branch');
    expect(
      selectCoachingNudge({
        enabled: true,
        running: false,
        hasPendingNeed: false,
        signals: fullSignals,
        dismissed: new Set(['try-folder', 'try-team-review', 'split-project', 'save-memory', 'automate-repeat', 'try-branch']),
      }),
    ).toBeNull();
  });

  it('scopes split-project nudge to coherent multi-step chats so unrelated scratchpad chats, projects, or short chats never trigger', () => {
    const signals: CoachingSignals = {
      ...zeroSignals(),
      completedChats: 1,
      editableCompletedChats: 1,
      longStandaloneChats: 2,
    };
    // Global (Home) evaluation sees coherent longStandaloneChats
    expect(selectCoachingNudge({ enabled: true, running: false, hasPendingNeed: false, signals })).toBe('split-project');
    // Active chat inside a Project, with < 8 turns, OR with 8+ UNRELATED turns must NOT show split-project
    expect(
      selectCoachingNudge({
        enabled: true,
        running: false,
        hasPendingNeed: false,
        signals,
        conversationUserTurns: 10,
        conversationInProject: true,
        conversationCoherent: true,
      }),
    ).toBeNull();
    expect(
      selectCoachingNudge({
        enabled: true,
        running: false,
        hasPendingNeed: false,
        signals,
        conversationUserTurns: 2,
        conversationInProject: false,
        conversationCoherent: true,
      }),
    ).toBeNull();
    expect(
      selectCoachingNudge({
        enabled: true,
        running: false,
        hasPendingNeed: false,
        signals,
        conversationUserTurns: 9,
        conversationInProject: false,
        conversationCoherent: false,
      }),
    ).toBeNull();
    // Active standalone chat with >= 8 coherent turns DOES show split-project
    expect(
      selectCoachingNudge({
        enabled: true,
        running: false,
        hasPendingNeed: false,
        signals: { ...signals, longStandaloneChats: 0 },
        conversationUserTurns: 8,
        conversationInProject: false,
        conversationCoherent: true,
      }),
    ).toBe('split-project');
    expect(splitProjectEligible({ userTurns: 8, inProject: false, coherent: true })).toBe(true);
    expect(splitProjectEligible({ userTurns: 8, inProject: false, coherent: false })).toBe(false);

    // Coherent zh-TW multi-step project thread -> true
    expect(
      isCoherentMultiStepChat([
        '幫我規劃 Q3 新品上線企劃，包含市場分析、定價與發布排程',
        '把市場分析那段補上競品比較表',
        '接著寫新聞稿初稿',
        '改一下新聞稿第二段的語氣，更正式一點',
        '再幫我補 Q3 發布排程的檢查清單',
        '好，那定價方案也整理成簡報大綱',
        '把剛剛的檢查清單和簡報大綱合併成交付文件',
        '最後再做一次全面風險審核',
      ]),
    ).toBe(true);

    // Coherent English multi-step thread -> true
    expect(
      isCoherentMultiStepChat([
        'Plan the checkout redesign with Stripe billing and mobile UX audit',
        'Expand the Stripe billing migration risks from above',
        'Draft the checkout error-state copy for declined cards',
        'Now refine the checkout mobile layout wireframe',
        'Add QA checklist items for Stripe webhook retries',
        'Continue with rollout milestones for the checkout redesign',
        'Revise the rollout timeline to fit two sprints',
        'Summarize all checkout deliverables into a release brief',
      ]),
    ).toBe(true);

    // 8 unrelated zh-TW scratchpad questions -> false
    expect(
      isCoherentMultiStepChat([
        '幫我把這段英文翻譯成中文',
        '推薦東京五天四夜自由行美食',
        'Excel VLOOKUP 出現 N/A 怎麼解',
        '寫一封祝同事生日快樂的訊息',
        '解釋一下 0050 跟標普五百的差別',
        'Python 怎麼把 JSON 轉成 CSV',
        '推薦三本週末適合看的科幻小說',
        '咖啡手沖水溫大概幾度比較好',
      ]),
    ).toBe(false);

    // 8 unrelated English scratchpad questions -> false
    expect(
      isCoherentMultiStepChat([
        'Translate this paragraph into Spanish',
        'Best ramen shops near Shinjuku station',
        'Fix VLOOKUP formula returning NA in Excel',
        'Write a short birthday wish for a teammate',
        'Explain index funds versus municipal bonds',
        'Convert JSON lines to CSV in Python',
        'Recommend three sci-fi novels for a flight',
        'Ideal water temperature for pour-over coffee',
      ]),
    ).toBe(false);

    // 8 short filler replies -> false
    expect(isCoherentMultiStepChat(['ok', 'thanks', 'yes', 'sure', '好', '謝謝', '收到', 'ok'])).toBe(false);
  });

  it('enforces Home card, New chat playbooks, Lead Brief Coach, and Focus tip visibility invariants', () => {
    expect(coachingHomeCardVisible({ enabled: true, hasReadyMember: true, completedCount: 0, dismissed: false })).toBe(true);
    expect(coachingHomeCardVisible({ enabled: false, hasReadyMember: true, completedCount: 0, dismissed: false })).toBe(false);
    expect(coachingHomeCardVisible({ enabled: true, hasReadyMember: false, completedCount: 0, dismissed: false })).toBe(false);
    expect(coachingHomeCardVisible({ enabled: true, hasReadyMember: true, completedCount: 4, dismissed: false })).toBe(false);
    expect(coachingHomeCardVisible({ enabled: true, hasReadyMember: true, completedCount: 2, dismissed: true })).toBe(false);

    // New chat 4 team workflow playbooks: visible for 0..3 experienced habits, hidden once all 4 are done,
    // while coaching snapshot is still loading, when coaching is off, once a question is typed, or inside a project
    for (const completedCount of [0, 1, 2, 3]) {
      expect(
        coachingNewChatPlaybooksVisible({
          enabled: true,
          snapshotLoaded: true,
          completedCount,
          hasQuestion: false,
          inProject: false,
        }),
      ).toBe(true);
    }
    for (const completedCount of [-1, 4, 5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(
        coachingNewChatPlaybooksVisible({
          enabled: true,
          snapshotLoaded: true,
          completedCount,
          hasQuestion: false,
          inProject: false,
        }),
      ).toBe(false);
    }
    expect(
      coachingNewChatPlaybooksVisible({
        enabled: false,
        snapshotLoaded: true,
        completedCount: 0,
        hasQuestion: false,
        inProject: false,
      }),
    ).toBe(false);
    expect(
      coachingNewChatPlaybooksVisible({
        enabled: true,
        snapshotLoaded: false,
        completedCount: 0,
        hasQuestion: false,
        inProject: false,
      }),
    ).toBe(false);
    expect(
      coachingNewChatPlaybooksVisible({
        enabled: true,
        snapshotLoaded: true,
        completedCount: 2,
        hasQuestion: true,
        inProject: false,
      }),
    ).toBe(false);
    expect(
      coachingNewChatPlaybooksVisible({
        enabled: true,
        snapshotLoaded: true,
        completedCount: 2,
        hasQuestion: false,
        inProject: true,
      }),
    ).toBe(false);

    // End-to-end snapshot check: 3/4 stages -> visible, 4/4 stages -> hidden
    const snap3 = buildCoachingSnapshot(true, {
      ...zeroSignals(),
      repliesWithFileChanges: 1,
      multiMemberChats: 1,
    });
    expect(snap3.completedCount).toBe(3);
    expect(
      coachingNewChatPlaybooksVisible({
        enabled: snap3.enabled,
        snapshotLoaded: true,
        completedCount: snap3.completedCount,
        hasQuestion: false,
        inProject: false,
      }),
    ).toBe(true);
    const snap4 = buildCoachingSnapshot(true, {
      ...zeroSignals(),
      repliesWithFileChanges: 1,
      multiMemberChats: 1,
      userMemoryCount: 1,
    });
    expect(snap4.completedCount).toBe(4);
    expect(
      coachingNewChatPlaybooksVisible({
        enabled: snap4.enabled,
        snapshotLoaded: true,
        completedCount: snap4.completedCount,
        hasQuestion: false,
        inProject: false,
      }),
    ).toBe(false);

    expect(
      coachingBriefCoachActive({
        coachingMode: true,
        allowClarify: true,
        isSchedule: false,
        unattended: false,
        noClarify: false,
        priorClarifyCount: 0,
      }),
    ).toBe(true);
    expect(
      coachingBriefCoachActive({
        coachingMode: true,
        allowClarify: true,
        isSchedule: true,
        unattended: false,
        noClarify: false,
        priorClarifyCount: 0,
      }),
    ).toBe(false);
    expect(
      coachingBriefCoachActive({
        coachingMode: true,
        allowClarify: true,
        isSchedule: false,
        unattended: false,
        noClarify: false,
        priorClarifyCount: 2,
      }),
    ).toBe(false);

    expect(
      coachingFocusTipVisible({ enabled: true, running: false, hasPendingNeed: false, isSharePage: false, nudge: 'save-memory' }),
    ).toBe(true);
    expect(coachingFocusTipVisible({ enabled: true, running: false, hasPendingNeed: true, isSharePage: false, nudge: 'save-memory' })).toBe(
      false,
    );
    expect(coachingFocusTipVisible({ enabled: true, running: false, hasPendingNeed: false, isSharePage: true, nudge: 'save-memory' })).toBe(
      false,
    );
  });

  it('persists Home dismissal and per-nudge dismissal in browser storage and resolves stage/nudge actions', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    try {
      expect(readHomeCoachingDismissed()).toBe(false);
      dismissHomeCoaching();
      expect(readHomeCoachingDismissed()).toBe(true);
      resetHomeCoachingDismissed();
      expect(readHomeCoachingDismissed()).toBe(false);

      expect(readDismissedNudges().size).toBe(0);
      const after = dismissCoachingNudge('try-folder');
      expect(after.has('try-folder')).toBe(true);
      expect(readDismissedNudges().has('try-folder')).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }

    expect(actionForCoachingStage('delegate')).toEqual({ kind: 'coach', stage: 'delegate' });
    expect(actionForCoachingStage('orchestrate')).toEqual({ kind: 'coach', stage: 'orchestrate' });
    expect(actionForCoachingStage('trust')).toEqual({ kind: 'coach', stage: 'trust' });
    expect(actionForCoachingStage('compound')).toEqual({ kind: 'coach', stage: 'compound' });

    expect(targetForCoachingNudge('try-folder')).toEqual({ href: '#/settings/cwd' });
    expect(targetForCoachingNudge('try-team-review')).toEqual({ playbook: 'brief-review', href: '#/new' });
    expect(targetForCoachingNudge('split-project')).toEqual({ href: '#/new-project' });
    expect(targetForCoachingNudge('save-memory')).toEqual({ href: '#/settings/lead' });
    expect(targetForCoachingNudge('automate-repeat')).toEqual({ href: '#/schedule' });
    expect(targetForCoachingNudge('try-branch')).toEqual({ art: 'try-branch' });
  });

  it('parses RELAY_COACHING_MODE config and exposes GET /api/coaching and PUT /api/settings coachingMode', async () => {
    expect(readConfig({}).config.coachingMode).toBe(true);
    expect(readConfig({ RELAY_COACHING_MODE: 'off' }).config.coachingMode).toBe(false);
    expect(readConfig({ RELAY_COACHING_MODE: 'on' }).config.coachingMode).toBe(true);
    expect(readConfig({ RELAY_COACHING_MODE: 'invalid' }).problems.length).toBeGreaterThan(0);

    const db = openDatabase(':memory:');
    const store = new Store(db);
    const settings = new SettingsStore(db);
    const hub = new Hub();
    const providers = new ProviderService(settings);
    const orchestrator = new Orchestrator(store, hub, settings);
    const app = createApp({ auth: null, store, settings, hub, orchestrator, providers });
    const headers = {
      host: '127.0.0.1:8789',
      origin: 'http://127.0.0.1:8789',
      'content-type': 'application/json',
      'x-relay-lang': 'en',
    };
    const req = (path: string, method = 'GET', body?: unknown) =>
      app.request(`http://127.0.0.1:8789${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });

    // Default enabled, 0/4 stages complete
    const s0 = (await (await req('/api/settings')).json()) as { coachingMode: boolean };
    expect(s0.coachingMode).toBe(true);

    const c0 = (await (await req('/api/coaching')).json()) as CoachingSnapshot;
    expect(c0.enabled).toBe(true);
    expect(c0.completedCount).toBe(0);
    expect(c0.nextStage).toBe('delegate');
    expect(c0.recommendedNudge).toBeNull();

    // Seed real SQLite rows across two read-only chats to verify behavioral aggregation
    db.prepare(
      `INSERT INTO conversations (id, title, created_at, updated_at, mode, rounds, max_hops, permission, cwd, auto_team)
       VALUES ('c1', 'First', 1, 1, 'roundtable', 1, 4, 'read-only', '/tmp', 1),
              ('c2', 'Second', 2, 2, 'roundtable', 1, 4, 'read-only', '/tmp', 1)`,
    ).run();
    db.prepare(
      `INSERT INTO messages (id, conversation_id, seq, author_kind, agent_id, agent_name, provider, created_at, status)
       VALUES ('m1', 'c1', 1, 'agent', 'a1', 'Claude', 'claude', 1, 'done'),
              ('m2', 'c1', 2, 'agent', 'a2', 'Codex', 'codex', 2, 'done'),
              ('m3', 'c2', 1, 'agent', 'a1', 'Claude', 'claude', 3, 'done')`,
    ).run();

    const c1 = (await (await req('/api/coaching?conversationId=c1')).json()) as CoachingSnapshot;
    expect(c1.signals.completedChats).toBe(2);
    expect(c1.signals.editableCompletedChats).toBe(0);
    expect(c1.signals.multiMemberChats).toBe(1);
    expect(c1.stages.find((s) => s.id === 'orchestrate')?.done).toBe(true);
    expect(c1.recommendedNudge).toBe('try-folder');

    // Invalid coachingMode value is rejected with 400
    const bad = await req('/api/settings', 'PUT', { coachingMode: 'yes' });
    expect(bad.status).toBe(400);

    // Turning coachingMode off disables coaching snapshot and recommended nudge
    const offRes = await req('/api/settings', 'PUT', { coachingMode: false });
    expect(offRes.status).toBe(200);
    const sOff = (await offRes.json()) as { coachingMode: boolean };
    expect(sOff.coachingMode).toBe(false);

    const cOff = (await (await req('/api/coaching')).json()) as CoachingSnapshot;
    expect(cOff.enabled).toBe(false);
    expect(cOff.recommendedNudge).toBeNull();
  });

  it('aggregates every Store.coachingSignals() metric accurately and excludes failed/skipped reviews and scheduled/project threads', () => {
    const db = openDatabase(':memory:');
    const store = new Store(db);

    // Groups: 1 real project (task_since set) + 1 plain group (task_since NULL)
    db.prepare(
      `INSERT INTO conversation_groups (id, name, position, created_at, task_since)
       VALUES ('proj1', 'Launch Project', 0, 1, 1),
              ('grp1', 'Plain Folder', 1, 1, NULL)`,
    ).run();

    // Conversations:
    // - c_edit: editable standalone chat with attachment, file change, ready review, 8 user turns
    // - c_proj: project chat with 9 user turns (must NOT count in longStandaloneChats)
    // - c_sched: scheduled chat with 9 user turns (must NOT count in longStandaloneChats)
    // - c_branch: branched chat with failed & skipped reviews (must NOT count in reviewedChats)
    db.prepare(
      `INSERT INTO conversations (id, title, created_at, updated_at, mode, rounds, max_hops, permission, approvals, cwd, auto_team, group_id, branch)
       VALUES ('c_edit', 'Editable', 1, 1, 'roundtable', 1, 4, 'edit', 'auto', '/tmp', 1, 'grp1', NULL),
              ('c_proj', 'Project Task', 2, 2, 'roundtable', 1, 4, 'edit', NULL, '/tmp', 1, 'proj1', NULL),
              ('c_sched', 'Scheduled Digest', 3, 3, 'roundtable', 1, 4, 'read-only', NULL, '/tmp', 1, NULL, NULL),
              ('c_branch', 'Branched', 4, 4, 'roundtable', 1, 4, 'read-only', NULL, '/tmp', 1, NULL, '{"sourceId":"c_edit"}')`,
    ).run();

    // Schedule linked to c_sched
    db.prepare(
      `INSERT INTO schedules (conversation_id, text, repeat, time_zone, lang, enabled, approvals, missed, updated_at)
       VALUES ('c_sched', 'Daily summary', '{"kind":"daily","time":"09:00"}', 'UTC', 'en', 1, 'skip', 'skip', 1)`,
    ).run();

    // Agent done messages
    db.prepare(
      `INSERT INTO messages (id, conversation_id, seq, author_kind, agent_id, agent_name, provider, created_at, status)
       VALUES ('m_a1', 'c_edit', 1, 'agent', 'a1', 'Claude', 'claude', 1, 'done'),
              ('m_a2', 'c_proj', 1, 'agent', 'a1', 'Claude', 'claude', 2, 'done')`,
    ).run();

    // Attachment part on c_edit + file change on m_a1
    db.prepare(
      `INSERT INTO message_parts (message_id, idx, type, text)
       VALUES ('m_a1', 0, 'attachment', '{"name":"spec.md"}')`,
    ).run();
    db.prepare(
      `INSERT INTO message_changes (message_id, idx, path, status, added, deleted)
       VALUES ('m_a1', 0, 'spec.md', 'modified', 10, 2)`,
    ).run();

    // Reviews: ready on c_edit (counts), failed & skipped on c_branch (must NOT count!)
    db.prepare(
      `INSERT INTO messages (id, conversation_id, seq, author_kind, created_at, status, review)
       VALUES ('m_rev_ok', 'c_edit', 2, 'system', 2, 'done', '{"status":"ready","summary":"Looks solid"}'),
              ('m_rev_fail', 'c_branch', 2, 'system', 2, 'done', '{"status":"failed","error":"timeout"}'),
              ('m_rev_skip', 'c_branch', 3, 'system', 3, 'done', '{"status":"skipped","reason":"simple"}')`,
    ).run();

    // 8 coherent user turns on c_edit (counts), 8 unrelated scratchpad turns on c_branch (excluded!),
    // 9 on c_proj (excluded), 9 on c_sched (excluded)
    const insUser = db.prepare(
      `INSERT INTO messages (id, conversation_id, seq, author_kind, created_at, status) VALUES (?, ?, ?, 'user', ?, 'done')`,
    );
    const insPart = db.prepare(`INSERT INTO message_parts (message_id, idx, type, text) VALUES (?, 0, 'text', ?)`);
    const coherentTurns = [
      'Plan the Q3 launch roadmap and pricing matrix',
      'Expand the Q3 launch risks and competitive pricing section',
      'Next step: draft the launch announcement blog post',
      'Refine the launch announcement tone for enterprise buyers',
      'Add a Q3 rollout checklist for the launch',
      'Continue with pricing FAQ bullets based on above',
      'Merge the launch checklist and pricing FAQ into one handoff doc',
      'Revise the final Q3 launch summary for executive review',
    ];
    const unrelatedTurns = [
      'Translate this paragraph into French',
      'Recommend Kyoto temples for autumn foliage',
      'Explain how sourdough starter fermentation works',
      'Write a birthday poem for my dog',
      'Compare mechanical keyboard switches brown vs red',
      'Debug an Excel pivot table date filter',
      'List five stretches for lower back stiffness',
      'What water temperature brews oolong tea best',
    ];
    for (let i = 0; i < coherentTurns.length; i++) {
      insUser.run(`u_e_${i}`, 'c_edit', 10 + i, 10 + i);
      insPart.run(`u_e_${i}`, coherentTurns[i]);
    }
    for (let i = 0; i < unrelatedTurns.length; i++) {
      insUser.run(`u_b_${i}`, 'c_branch', 10 + i, 10 + i);
      insPart.run(`u_b_${i}`, unrelatedTurns[i]);
    }
    for (let i = 0; i < 9; i++) {
      insUser.run(`u_p_${i}`, 'c_proj', 10 + i, 10 + i);
      insPart.run(`u_p_${i}`, coherentTurns[i % coherentTurns.length]);
    }
    for (let i = 0; i < 9; i++) {
      insUser.run(`u_s_${i}`, 'c_sched', 10 + i, 10 + i);
      insPart.run(`u_s_${i}`, coherentTurns[i % coherentTurns.length]);
    }

    // Side follow-up thread
    db.prepare(
      `INSERT INTO side_follow_up_threads (id, conversation_id, message_id, agent_id, agent_name, provider, kind, created_at, updated_at)
       VALUES ('sf1', 'c_edit', 'm_a1', 'a1', 'Claude', 'claude', 'message', 1, 1)`,
    ).run();

    // Memories: 1 agent auto-saved active + 1 user-authored active + 1 agent active pinned by user + 1 archived (excluded)
    db.prepare(
      `INSERT INTO memories (id, text, basis, state, pinned, author, created_at, updated_at)
       VALUES ('mem_agent', 'Auto-saved tone note', 'inferred', 'active', NULL, '{"kind":"agent","name":"Claude","provider":"claude"}', 1, 1),
              ('mem_user', 'Prefer concise tables', 'user', 'active', NULL, '{"kind":"user"}', 1, 1),
              ('mem_pinned', 'Always include TL;DR', 'checked', 'active', 'user', '{"kind":"agent","name":"Claude","provider":"claude"}', 1, 1),
              ('mem_arch', 'Old archived note', 'user', 'archived', 'user', '{"kind":"user"}', 1, 1)`,
    ).run();

    // Custom preset
    db.prepare(
      `INSERT INTO presets (id, name, description, mode, rounds, max_hops, permission, created_at)
       VALUES ('pre1', 'Review Squad', 'Draft + review', 'roundtable', 1, 4, 'read-only', 1)`,
    ).run();

    const sigEdit = store.coachingSignals('c_edit');
    expect(sigEdit.completedChats).toBe(2);
    expect(sigEdit.editableCompletedChats).toBe(2);
    expect(sigEdit.chatsWithAttachments).toBe(1);
    expect(sigEdit.repliesWithFileChanges).toBe(1);
    expect(sigEdit.reviewedChats).toBe(1);
    expect(sigEdit.branchedChats).toBe(1);
    expect(sigEdit.sideFollowUpCount).toBe(1);
    expect(sigEdit.longStandaloneChats).toBe(1);
    expect(sigEdit.memoryCount).toBe(3);
    expect(sigEdit.userMemoryCount).toBe(2);
    expect(sigEdit.customTemplateCount).toBe(1);
    expect(sigEdit.scheduleCount).toBe(1);
    expect(sigEdit.projectCount).toBe(1);
    expect(sigEdit.currentChatUserTurns).toBe(8);
    expect(sigEdit.currentChatInProject).toBe(false);
    expect(sigEdit.currentChatCoherent).toBe(true);

    const sigBranch = store.coachingSignals('c_branch');
    expect(sigBranch.currentChatUserTurns).toBe(8);
    expect(sigBranch.currentChatCoherent).toBe(false);

    const sigProj = store.coachingSignals('c_proj');
    expect(sigProj.currentChatUserTurns).toBe(9);
    expect(sigProj.currentChatInProject).toBe(true);
    expect(sigProj.currentChatCoherent).toBe(true);

    const sigUnknown = store.coachingSignals('does-not-exist');
    expect(sigUnknown.currentChatUserTurns).toBeUndefined();
    expect(sigUnknown.currentChatInProject).toBeUndefined();
    expect(sigUnknown.currentChatCoherent).toBeUndefined();
  });

  it('wires Lead Brief Coach into buildPlannerPrompt and coaching snapshot into Ask Lead', () => {
    const baseCtx = {
      available: ['claude' as const],
      presets: [],
      catalog: [],
      providers: [],
    };
    const baseSettings = { mode: 'roundtable' as const, rounds: 1, maxHops: 4, permission: 'read-only' as const, cwd: '/tmp' };

    const withCoach = buildPlannerPrompt('Help me write a proposal', baseSettings, baseCtx, {
      allowClarify: true,
      coachingMode: true,
    });
    expect(withCoach).toContain('Collaboration coaching is enabled');

    const withoutCoach = buildPlannerPrompt('Help me write a proposal', baseSettings, baseCtx, {
      allowClarify: true,
      coachingMode: false,
    });
    expect(withoutCoach).not.toContain('Collaboration coaching is enabled');

    const scheduledCoach = buildPlannerPrompt('Weekly digest', baseSettings, baseCtx, {
      allowClarify: true,
      coachingMode: true,
      schedule: { newChat: true },
    });
    expect(scheduledCoach).not.toContain('Collaboration coaching is enabled');

    const snap = buildCoachingSnapshot(true, { ...zeroSignals(), completedChats: 3 });
    const askCtx = workspaceAskContext({
      conversations: [],
      groups: [],
      notifications: [],
      setup: {
        lead: 'Claude',
        focusReading: true,
        longTermMemory: true,
        suggestions: true,
        costOptimization: false,
        voiceMode: 'local',
        voiceReady: false,
        connectedApps: [],
        pausedProviders: [],
        customAcpCount: 0,
      },
      coaching: snap,
      question: 'How can I collaborate better with my team?',
    });
    const askPrompt = buildWorkspaceAskPrompt(askCtx, 'How can I collaborate better with my team?');
    expect(askPrompt).toContain('"recommendedNudge":"try-folder"');
    expect(askPrompt).toContain('personal');
    expect(askPrompt).toContain('AI collaboration coaching mode');

    // Stage coaching prompt instructs mindset explanation + step-by-step guidance + handoff draft
    const stagePrompt = buildWorkspaceAskPrompt(askCtx, 'Coach me on Stage 2', [], [], undefined, 'orchestrate');
    expect(stagePrompt).toContain('Interactive Stage Coaching Mode (ACTIVE for "orchestrate")');
    expect(stagePrompt).toContain('Step 1 (Mindset & working-mode shift)');
    expect(stagePrompt).toContain('one-click launch handoff');

    // Handoff draft sanitization enforces allowlists, redacts secrets, and rejects traversal/URLs
    expect(
      sanitizeWorkspaceAskDraft(
        'action',
        'new',
        {
          prompt: 'Draft the Q3 brief using sk-secret-123456',
          projectName: 'Should be stripped on new chat',
          cwds: ['/Users/demo/q3', '../etc/passwd', 'https://evil.test/x', '/Users/demo/q3'],
          leadReview: true,
        },
        ['sk-secret-123456'],
      ),
    ).toEqual({
      prompt: 'Draft the Q3 brief using [redacted]',
      cwds: ['/Users/demo/q3'],
      leadReview: true,
    });
    expect(
      sanitizeWorkspaceAskDraft('action', 'new-project', {
        prompt: 'Plan launch',
        projectName: 'Q3 Launch',
        cwds: ['/Users/demo/launch'],
      }),
    ).toEqual({
      prompt: 'Plan launch',
      projectName: 'Q3 Launch',
      cwds: ['/Users/demo/launch'],
    });
    expect(sanitizeWorkspaceAskDraft('settings', 'lead', { prompt: 'nope' })).toBeUndefined();
    expect(sanitizeWorkspaceAskDraft('action', 'tour', { prompt: 'nope' })).toBeUndefined();

    const decided = decideWorkspaceAsk(
      {
        answer: 'Here is your ready-to-launch brief.',
        routes: [
          {
            kind: 'action',
            target: 'new',
            section: '',
            label: 'Launch in New chat',
            reason: 'Pre-filled with your brief and folder.',
            draft: { prompt: 'Summarize Q3 report', cwds: ['/Users/demo/q3'], leadReview: true },
          },
          {
            kind: 'action',
            target: 'inbox',
            section: '',
            label: 'Inbox',
            reason: 'Check notifications',
            draft: { prompt: 'must be dropped' },
          },
        ],
      },
      { conversations: [], groups: [] },
      'Ready to go',
    );
    expect(decided.routes[0]?.draft).toEqual({ prompt: 'Summarize Q3 report', cwds: ['/Users/demo/q3'], leadReview: true });
    expect(decided.routes[1]?.draft).toBeUndefined();
  });

  it('indexes Collaboration coaching in Settings search in both English and 繁體中文', () => {
    const enEntries = settingsEntries(en);
    const zhEntries = settingsEntries(zhTW);
    expect(enEntries.some((e) => e.anchor === 'settings-lead-coaching')).toBe(true);
    expect(zhEntries.some((e) => e.anchor === 'settings-lead-coaching')).toBe(true);
    expect(en.sidebar.askLeadStarters.some((s) => s.includes('more done with less effort'))).toBe(true);
    expect(zhTW.sidebar.askLeadStarters.some((s) => s.includes('更省力'))).toBe(true);
  });

  it('resolves first-run spotlight steps, targets, and browser dismissal persistence', () => {
    expect(isSpotlightStep('home-add-member')).toBe(true);
    expect(isSpotlightStep('new-chat-ask')).toBe(true);
    expect(isSpotlightStep('bogus')).toBe(false);

    const base = {
      coachingMode: true,
      firstRunSteps: true,
      providersLoaded: true,
      hasReadyMember: false,
      membersConfirmed: false,
      dismissed: false,
      modalOpen: false,
    };
    expect(firstRunSpotlightStep({ ...base, route: 'home' })).toBe('home-add-member');
    expect(firstRunSpotlightStep({ ...base, route: 'settings' })).toBe('settings-connect-member');
    // Stays on settings-connect-member even with ready member(s) until user clicks Next step (membersConfirmed: true)
    expect(firstRunSpotlightStep({ ...base, hasReadyMember: true, membersConfirmed: false, route: 'settings' })).toBe(
      'settings-connect-member',
    );
    expect(firstRunSpotlightStep({ ...base, hasReadyMember: true, membersConfirmed: true, route: 'settings' })).toBe('settings-start-chat');
    expect(firstRunSpotlightStep({ ...base, hasReadyMember: true, route: 'home' })).toBe('home-start-chat');
    expect(firstRunSpotlightStep({ ...base, hasReadyMember: true, route: 'new' })).toBe('new-chat-ask');

    // Off whenever disabled, after first chat, dismissed, modal open, or still loading providers
    expect(firstRunSpotlightStep({ ...base, coachingMode: false, route: 'home' })).toBeNull();
    expect(firstRunSpotlightStep({ ...base, firstRunSteps: false, route: 'home' })).toBeNull();
    expect(firstRunSpotlightStep({ ...base, dismissed: true, route: 'home' })).toBeNull();
    expect(firstRunSpotlightStep({ ...base, modalOpen: true, route: 'home' })).toBeNull();
    expect(firstRunSpotlightStep({ ...base, providersLoaded: false, route: 'home' })).toBeNull();

    expect(spotlightStepNumber('home-add-member')).toBe(1);
    expect(spotlightStepNumber('settings-connect-member')).toBe(1);
    expect(spotlightStepNumber('settings-start-chat')).toBe(2);
    expect(spotlightStepNumber('home-start-chat')).toBe(2);
    expect(spotlightStepNumber('new-chat-ask')).toBe(3);

    expect(spotlightTargetSelector('home-add-member')).toBe('.home-split');
    expect(spotlightTargetSelector('settings-connect-member', 'overview')).toBe('.settings-panels');
    expect(spotlightTargetSelector('settings-connect-member', 'claude')).toBe('#settings-claude');
    expect(spotlightTargetSelector('settings-start-chat')).toBe('.overview-next-step a.primary');
    expect(spotlightTargetSelector('new-chat-ask')).toBe('.first-task');

    const map = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
    });
    try {
      expect(readSpotlightDismissed()).toBe(false);
      dismissSpotlight();
      expect(readSpotlightDismissed()).toBe(true);
      resetSpotlightDismissed();
      expect(readSpotlightDismissed()).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
