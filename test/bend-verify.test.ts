import { execFileSync } from 'node:child_process';
import {
  existsSync,
  readFileSync,
  readdirSync,
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { prepareProjectInputs, ProjectInputReaders } from '../src/server/projectInputs';
import { projectInputsRoot, protectedReads, agentProtectedReads } from '../src/server/protect';
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { checkBendProofs, compileBendModules, findBendBinary } from '../scripts/bend-check';
import { mayReviewAgain } from '../src/shared/review';
import {
  CHECK_LIMITS,
  MEETING_LIMITS,
  LEAD_RUN_KINDS,
  NATIVE_OFF_SUPPORT,
  NATIVE_ON_SUPPORT,
  PROVIDERS,
  SUBAGENTS_FULL_ACCESS_ONLY,
  TASK_LIMITS,
  approvalsOf,
  levelSettings,
  permissionLevel,
  leadRunForcedAllOff,
  leadRunMayTurnOn,
  nativeOffFor,
  type ChatMessage,
  type Conversation,
  type ConversationSummary,
  type GatewayGroup,
  type HookTools,
  type LeadNativeConfig,
  type LeadRunKind,
  type Permission,
  type PermissionLevel,
  type Provider,
} from '../src/shared/types';
import { neverReviewed, nothingToReview, userMessages, userWords } from '../src/server/approvalReview';
import {
  askersGoOn,
  byUser,
  exploresSuggestion,
  Orchestrator,
  relayHandsOff,
  relayHops,
  relayStarters,
  runDirect,
  scheduledSkillSend,
  newChatSkillSend,
  skillMayStart,
} from '../src/server/orchestrator';
import { Hub } from '../src/server/hub';
import { SettingsStore } from '../src/server/settings';
import { setRepoStore } from '../src/server/workspace';
import { slow } from './timeouts';
import { autoFixStep, blocking, compilePattern, isProtected, needsFix } from '../src/shared/checks';
import { endpointProblem } from '../src/server/push';
import { retryDelayMs } from '../src/shared/tracking';
import { AlertTracker, alertFor, needsOf, suggestedAdjustments } from '../src/shared/notify';
import { handBackOf, handedBack, pendingJobHandBack, relayMade } from '../src/shared/handBack';
import { jobWakesInARow } from '../src/server/jobs';

import { checkReorganize } from '../src/server/grouping';
import { decodeAttachments } from '../src/server/attachments';
import { notesKept, Store } from '../src/server/store';
import { fileKey, openDatabase } from '../src/server/db';
import { importChatFiles, projectReadDirs } from '../src/server/projectFolders';
import { checkRandomScans } from './scanTrees';
import { attemptsOf } from './turnAttempts';
import { messageTarget, splitTask } from '../src/shared/task';
import { applyTaskOps, holdsTaskMessage, openingGoes, runEndStep, taskDone, wakesInARow } from '../src/server/taskGroups';
import { normalizeProjectStart, projectStartOptions } from '../src/web/taskGroups';
import { closesLoop, dependsGraph, dependsProblem } from '../src/shared/taskDepends';
import { needsPlanOpening, planEditable } from '../src/server/projectPlan';
import { adjustmentTarget } from '../src/server/projectAdjustments';
import { MeetingService } from '../src/server/meetings';
import { resolveCloudApi, VoiceService } from '../src/server/voice';
import {
  CONTEXT_LIMITS,
  CONTEXT_TOOL_NAMES,
  ContextWorkspaceStore,
  captureCommandOutput,
  contextTools,
  pageDumpUrl,
  readIndexableFile,
  withContextHooks,
  type ContextRunDeps,
} from '../src/server/contextWorkspace';
import type { GatewayContext, GatewayTool, ToolGateway } from '../src/server/gateway';
import type { HookCall, HookResult, TurnHooks } from '../src/server/hooks';
import type { McpNet } from '../src/server/oauth/net';
import { Outbox } from '../src/server/outbox';
import { runners } from '../src/server/agents';
import { piGated } from '../src/server/agents/pi';
import { AgentRunError, HooksUnavailableError, withoutOptionalHooks, type RunOptions, type RunResult } from '../src/server/agents/types';
import { isWithin, type RelaySandboxSpec } from '../src/server/relaySandbox';
import { uiSpecAsks, validateUiAnswer } from '../src/shared/ui';
import { parseWidgetBridgeMessage } from '../src/web/widget';
import {
  foldsAway,
  needsYou,
  recordsRead,
  atReadingEnd,
  replyFolds,
  roundDigest,
  segmentLayer,
  startsRound,
  waitsOnUser,
  type NeedsItem,
} from '../src/web/focus';
import type { Segment } from '../src/web/chat';
import { decideApproval, decideLeadReviewNeeded, decideRoundContinue, type DecisionDeps } from '../src/server/decisionModel';
import { recommendedDecisionPreset } from '../src/server/decisionSetup';
import { validLabs } from '../src/server/validate';
import { scheduleSkillsDesign } from '../src/shared/skills';
import {
  RETRIED_KINDS,
  fallbackChoices,
  freshSessionRetry,
  recoveryStep,
  resumesAfterRestart,
  type RecoveryInput,
  type RunErrorKind,
} from '../src/server/turnRecovery';

describe('findBendBinary cross-platform lookup', () => {
  it('respects BEND_BIN, custom env.PATH, and Windows bend.exe without spawning a shell', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-bend-bin-'));
    try {
      const binDir = join(dir, 'custom-path');
      mkdirSync(binDir, { recursive: true });
      const posixBin = join(binDir, 'bend');
      const winBin = join(binDir, 'bend.exe');
      writeFileSync(posixBin, '#!/bin/sh\n');
      writeFileSync(winBin, '');
      if (process.platform !== 'win32') chmodSync(posixBin, 0o755);

      expect(findBendBinary({ BEND_BIN: dir, BEND_HOME: join(dir, 'none'), PATH: '' }, 'linux')).toBeUndefined();
      // Explicit BEND_BIN wins
      expect(findBendBinary({ BEND_BIN: posixBin, BEND_HOME: join(dir, 'none'), PATH: '' }, 'linux')).toBe(posixBin);
      // Custom PATH finds bend on POSIX
      expect(findBendBinary({ BEND_HOME: join(dir, 'none'), PATH: binDir }, 'darwin')).toBe(posixBin);
      // Custom PATH finds bend.exe on Windows with `;` delimiter
      expect(findBendBinary({ BEND_HOME: join(dir, 'none'), PATH: `${join(dir, 'missing')};${binDir}` }, 'win32')).toBe(winBin);
      const homeBin = join(dir, 'bin');
      mkdirSync(homeBin);
      writeFileSync(join(homeBin, 'bend.exe'), '');
      expect(findBendBinary({ BEND_HOME: dir, PATH: binDir }, 'win32')).toBe(join(homeBin, 'bend.exe'));
      // Missing everywhere returns undefined cleanly
      expect(findBendBinary({ BEND_HOME: join(dir, 'none'), PATH: join(dir, 'missing') }, 'linux')).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

const bendBin = findBendBinary();

describe('Bend 2 where it is required', () => {
  // CI installs Bend and sets BEND_REQUIRED, so that a bend it cannot find fails there instead of
  // skipping every proof and cross-check below.
  it.runIf(!!process.env.BEND_REQUIRED)('finds bend when BEND_REQUIRED is set', () => {
    expect(bendBin, 'BEND_REQUIRED is set, but no bend was found (BEND_BIN, $BEND_HOME/bin or ~/.bend/bin, PATH)').toBeTruthy();
  });
});

describe.skipIf(!bendBin)('Bend 2 formal laws, proofs, and JS model cross-checks', () => {
  it('checks all formal laws in LAWS.bend / PROOF.bend with ALL PROOFS CHECK', () => {
    const out = checkBendProofs(bendBin!);
    expect(out).toContain('ALL PROOFS CHECK');
  });

  const mkUser = (extra: Partial<ChatMessage> = {}): ChatMessage => ({
    id: 'm',
    author: { kind: 'user' },
    createdAt: 1,
    parts: [{ type: 'text', text: 'hello' }],
    status: 'done',
    ...extra,
  });

  const originCases: [string, Partial<ChatMessage>, boolean][] = [
    ['OriginHuman', {}, true],
    ['OriginScheduled', { scheduled: true }, true],
    ['OriginJobWake', { eventSource: 'job' }, false],
    ['OriginAutoFix', { autoFix: { attempt: 1, of: 3 } }, false],
    ['OriginUserTaskWake', { taskWake: { byUser: true } }, false],
    ['OriginAgentTaskWake', { taskWake: { attempt: 1, of: 3 } }, false],
    ['OriginSuggested', { suggested: true }, false],
  ];
  let outDir: string;
  beforeAll(() => {
    outDir = mkdtempSync(join(tmpdir(), 'relay-bend-test-'));
    compileBendModules(bendBin!, outDir);
  }, 60_000);
  afterAll(() => {
    if (outDir) rmSync(outDir, { recursive: true, force: true });
  });
  const load = async (name: string) =>
    (await import(pathToFileURL(join(outDir, name + '.mjs')).href)).default as Record<string, (...args: unknown[]) => unknown>;

  it('matches retry delivery to chat membership and the persisted opening-message receipt', async () => {
    const projects = await load('projects');
    for (const member of [false, true]) {
      for (const received of [false, true]) {
        expect(projects.needs_plan_opening!(member, received)).toBe(needsPlanOpening(member, received));
      }
    }
  });

  it('distinguishes the project and exploration workspaces while preserving lead authorship', async () => {
    const projects = await load('projects');
    const cases = [
      ['OrdinaryOpening', undefined],
      ['ProjectOpening', 'project'],
      ['ExplorationOpening', 'exploration'],
    ] as const;
    for (const [source, openingSource] of cases) {
      const message = mkUser({ openingSource, suggested: Boolean(openingSource) });
      expect(exploresSuggestion({ messages: [message] })).toBe(projects.forces_exploration_worktree!({ $: source }));
      expect(userMessages([message]).length).toBe(openingSource ? 0 : 1);
    }
  });

  it('cross-checks accepted card reopenings and stale batches against the stored proposal', async () => {
    const projects = await load('projects');
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      for (const currentVersion of [true, false]) {
        for (const selected of [true, false]) {
          for (const targetsCurrent of [true, false]) {
            const group = [currentVersion, selected, targetsCurrent].join('-');
            store.createGroup({ id: group, name: group });
            store.setTaskGroup(group, true, 'Review the release', 1);
            const items = ['Payment test', 'Receipt test'].map((title) => {
              const card = store.addTaskCard(group, { title, status: 'done', author: { kind: 'user' } })!;
              return { kind: 'reopen' as const, id: 'review-' + card.id, cardId: card.id, title, reason: 'Checkout changed' };
            });
            const board = store.taskBoard(group)!;
            const targets = Object.fromEntries(items.map((item) => [item.id, adjustmentTarget(board, item)]));
            store.setAdjustments(group, { version: 'v1', at: 1, state: 'proposed', items, targets });
            const [payment, receipt] = items;
            if (!targetsCurrent) store.updateTaskCard(group, receipt.cardId, { status: 'blocked' });
            const selection = selected ? [payment.id, receipt.id] : [receipt.id];
            const accept = () => store.reserveAdjustments(group, currentVersion ? 'v1' : 'old', selection, []);
            if (currentVersion && targetsCurrent) accept();
            else expect(accept).toThrow();
            expect(store.taskCard(group, payment.cardId)?.status === 'doing').toBe(
              projects.applies_adjustment!(currentVersion, selected, targetsCurrent),
            );
            expect(store.taskCard(group, receipt.cardId)?.status).toBe(!targetsCurrent ? 'blocked' : currentVersion ? 'doing' : 'done');
          }
        }
      }
    } finally {
      db.close();
    }
  });

  it('cross-checks suggestedAdjustments against Bend surfaces_adjustment across every state, item count, and retry combination', async () => {
    const projects = await load('projects');
    const item = { kind: 'reopen' as const, id: 'a1', cardId: 'c1', title: 'Card', reason: 'Changed' };
    const states = [
      [undefined, 'AdjNone'],
      ['planning', 'AdjPlanning'],
      ['proposed', 'AdjProposed'],
      ['applying', 'AdjApplying'],
      ['failed', 'AdjFailed'],
    ] as const;
    for (const [state, tag] of states) {
      for (const hasItems of [false, true]) {
        for (const isRetry of [false, true]) {
          const plan = state
            ? {
                version: 'v1',
                at: 1,
                state,
                items: hasItems ? [item] : [],
                ...(isRetry ? { retryIds: [item.id] } : {}),
              }
            : undefined;
          const actual = suggestedAdjustments(plan).length > 0;
          expect(actual).toBe(projects.surfaces_adjustment!({ $: tag }, hasItems, isRetry));
        }
      }
    }
  });

  it('cross-checks a new task whose dependency was renamed since the review as a stale target', async () => {
    const projects = await load('projects');
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const chat = (id: string, title: string, createdAt: number): Conversation => ({
        id,
        title,
        createdAt,
        updatedAt: createdAt,
        agents: [],
        settings: { mode: 'relay', rounds: 1, maxHops: 5, permission: 'read-only', cwd: tmpdir() },
        messages: [],
        agentState: {},
        worktrees: {},
      });
      for (const targetsCurrent of [true, false]) {
        const group = 'depends-' + targetsCurrent;
        store.createGroup({ id: group, name: group });
        store.setTaskGroup(group, true, 'Review the release', 1);
        const payment = chat(group + '-payment', 'Payment test', 1);
        store.create(payment);
        store.moveToGroup(payment.id, group);
        const item = {
          kind: 'add' as const,
          id: 'add-' + group,
          title: 'Receipt test',
          purpose: 'Checks the receipts',
          message: 'Check the receipts',
          reason: 'Checkout changed',
          dependsOn: ['Payment test'],
        };
        const targets = { [item.id]: adjustmentTarget(store.taskBoard(group)!, item) };
        store.setAdjustments(group, { version: 'v1', at: 1, state: 'proposed', items: [item], targets });
        if (!targetsCurrent) {
          payment.title = 'Payment check';
          store.saveMeta(payment);
        }
        const accept = () => store.reserveAdjustments(group, 'v1', [item.id], [chat(group + '-receipt', 'Receipt test', 2)]);
        if (targetsCurrent) accept();
        else expect(accept).toThrow();
        const made = store.taskThreads(group).find((th) => th.title === 'Receipt test');
        expect(Boolean(made)).toBe(projects.applies_adjustment!(true, true, targetsCurrent));
        if (made) expect(made.dependsOn).toEqual([payment.id]);
      }
    } finally {
      db.close();
    }
  });

  it('cross-checks group-to-project start mode normalization against Bend effective_project_start', async () => {
    const projects = await load('projects');
    const modes = [
      ['review', 'StartReview'],
      ['auto', 'StartAuto'],
      ['manual', 'StartManual'],
    ] as const;
    const toTs = (v: unknown) =>
      (v as { $?: string })?.$ === 'StartReview' ? 'review' : (v as { $?: string })?.$ === 'StartAuto' ? 'auto' : 'manual';
    for (const hasExistingChats of [false, true]) {
      for (const [mode, tag] of modes) {
        const expected = toTs(projects.effective_project_start!({ $: tag }, hasExistingChats));
        expect(normalizeProjectStart(mode, hasExistingChats)).toBe(expected);
        if (hasExistingChats) {
          expect(projectStartOptions(true)).not.toContain('auto');
          expect(normalizeProjectStart(mode, true)).not.toBe('auto');
        }
      }
    }
    // Cross-check server-side Orchestrator.planProject() against Bend effective_project_start.
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const orchestrator = new Orchestrator(store, new Hub(), new SettingsStore(db));
      vi.spyOn(orchestrator.drafts, 'project').mockImplementation(() => new Promise(() => {}));
      for (const hasExistingChats of [false, true]) {
        for (const [mode, tag] of [
          ['review', 'StartReview'],
          ['auto', 'StartAuto'],
        ] as const) {
          const group = `start-${hasExistingChats}-${mode}`;
          store.createGroup({ id: group, name: group });
          store.setTaskGroup(group, true, 'Plan work', 1);
          if (hasExistingChats) {
            const convId = `chat-${group}`;
            store.create({
              id: convId,
              title: 'Existing',
              createdAt: 1,
              updatedAt: 1,
              agents: [],
              messages: [],
              agentState: {},
              worktrees: {},
              settings: { mode: 'relay', autoTeam: true, rounds: 1, maxHops: 5, permission: 'read-only', cwd: outDir },
            });
            store.moveToGroup(convId, group);
          }
          orchestrator.planProject(group, mode);
          const expected = toTs(projects.effective_project_start!({ $: tag }, hasExistingChats));
          expect(store.taskPlan(group)?.mode).toBe(expected);
          orchestrator.dropProjectPlan(group);
        }
      }
    } finally {
      db.close();
    }
  });

  it('cross-checks a plan changed by hand against the version the page shows, its state and its reserved chats', async () => {
    const projects = await load('projects');
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const orchestrator = new Orchestrator(store, new Hub(), new SettingsStore(db));
      const threads = [{ title: 'Write', purpose: '', message: 'Write the notes' }];
      for (const currentVersion of [true, false]) {
        for (const state of ['proposed', 'planning', 'starting', 'failed'] as const) {
          for (const reserved of [false, true]) {
            const group = ['plan', currentVersion, state, reserved].join('-');
            store.createGroup({ id: group, name: group });
            store.setTaskGroup(group, true, 'Write the notes', 1);
            const plan = {
              state,
              mode: 'review' as const,
              version: 'v1',
              at: 1,
              threads,
              ...(reserved ? { launch: { ids: ['made'], suggested: false } } : {}),
            };
            store.setTaskPlan(group, plan);
            const version = currentVersion ? 'v1' : 'old';
            const edits = projects.edits_plan!(currentVersion, state === 'proposed', reserved);
            expect(planEditable(plan, version)).toBe(edits);
            const edit = () =>
              orchestrator.editProjectPlan(group, version, 0, { title: 'Draft', purpose: '', message: 'Draft the notes', dependsOn: [] });
            if (edits) edit();
            else expect(edit).toThrow();
            const kept = store.storedTaskPlan(group)!;
            expect(kept.threads![0]!.title).toBe(edits ? 'Draft' : 'Write');
            // Changed, it is another version: a page that saw the old one starts nothing.
            expect(kept.version !== 'v1').toBe(edits);
          }
        }
      }
    } finally {
      db.close();
    }
  });

  it('cross-checks manual processing against project membership, pending messages, user decisions and the queue', async () => {
    const projects = await load('projects');
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const orchestrator = new Orchestrator(store, new Hub(), new SettingsStore(db));
      // The production guard runs against the real store. Stop at the point where it would launch a team.
      const start = vi.spyOn(orchestrator as unknown as { start: () => Promise<void> }, 'start').mockResolvedValue(undefined);
      for (const unread of [true, false]) {
        const group = 'project-' + unread;
        store.createGroup({ id: group, name: group });
        store.setTaskGroup(group, true, 'Review the release', 1);
        store.create({
          id: group,
          title: 'Verify release',
          createdAt: 1,
          updatedAt: 1,
          agents: [],
          messages: [],
          agentState: {},
          worktrees: {},
          settings: { mode: 'relay', autoTeam: true, rounds: 1, maxHops: 5, permission: 'read-only', cwd: outDir },
        });
        store.moveToGroup(group, group);
        if (unread) store.addTaskMessage(group, { text: 'Prices have changed' });
        const conv = store.get(group)!;
        for (const member of [true, false]) {
          for (const needsUser of [true, false]) {
            conv.pause = needsUser
              ? { mode: 'relay', askers: ['writer'], rest: [], participants: ['writer'], rounds: 1, round: 1 }
              : undefined;
            for (const idle of [true, false]) {
              conv.queue = idle ? [] : [mkUser()];
              start.mockClear();
              const allowed = projects.can_process_pending!(needsUser, member, unread, idle);
              const process = orchestrator.readTaskMessages(member ? group : 'previous-project', group);
              if (allowed) await process;
              else await expect(process).rejects.toMatchObject({ status: 409 });
              expect(start).toHaveBeenCalledTimes(allowed ? 1 : 0);
            }
          }
        }
      }
    } finally {
      db.close();
    }
  });

  it('cross-checks removal and family moves while a project share is queued and after it finishes', async () => {
    const projects = await load('projects');
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const orchestrator = new Orchestrator(store, new Hub(), new SettingsStore(db));
      for (const id of ['sharing', 'other']) {
        store.createGroup({ id, name: id });
        store.setTaskGroup(id, true, 'Release', 1, { root: join(outDir, id) });
        store.create({
          id,
          title: id,
          createdAt: 1,
          updatedAt: 1,
          agents: [],
          messages: [],
          agentState: {},
          worktrees: {},
          settings: { mode: 'relay', rounds: 1, maxHops: 5, permission: 'read-only', cwd: join(outDir, id) },
        });
        store.moveToGroup(id, id);
      }
      const queued = orchestrator.shareWork('sharing', 'Ready');
      for (const pending of [true, false]) {
        if (!pending) await queued;
        // Start both operations before awaiting either: the share has no worktree and finishes on its next turn.
        const checks = ['other', 'sharing'].map(async (id) => {
          const allowed = projects.share_allows_lifecycle!(pending, id === 'sharing');
          const remove = () => orchestrator.prepareProjectRemoval(id);
          const move = orchestrator.moveFamilyToProject(id, null);
          if (allowed) {
            expect(remove).not.toThrow();
            await expect(move).resolves.toBeUndefined();
          } else {
            expect(remove).toThrow(expect.objectContaining({ status: 409 }));
            await expect(move).rejects.toMatchObject({ status: 409 });
          }
        });
        await Promise.all(checks);
      }
    } finally {
      db.close();
    }
  });

  it('checks permission levels and approval provenance', async () => {
    const permMod = await load('permissions');
    const levelPairs: [PermissionLevel, { $: string }][] = [
      ['read-only', { $: 'LevelReadOnly' }],
      ['edit', { $: 'LevelEdit' }],
      ['auto', { $: 'LevelAuto' }],
      ['full', { $: 'LevelFull' }],
    ];
    const toPermTag = (p: Permission) => ({ $: p === 'read-only' ? 'ReadOnly' : p === 'edit' ? 'Edit' : 'Full' });
    const toApprTag = (a: 'ask' | 'deny' | 'auto' | undefined) => ({
      $: a === 'deny' ? 'Deny' : a === 'auto' ? 'Auto' : 'Ask',
    });

    for (const [tsLvl, bendLvl] of levelPairs) {
      const tsSet = levelSettings(tsLvl, {});
      const bendSet = permMod.level_settings!(bendLvl) as { $: string; perm: { $: string }; approvals: { $: string } };
      expect(bendSet.perm.$).toBe(toPermTag(tsSet.permission).$);
      expect(bendSet.approvals.$).toBe(toApprTag(approvalsOf(tsSet.approvals, tsSet.permission).approvals).$);
      expect((permMod.permission_level!(bendSet) as { $: string }).$).toBe(bendLvl.$);
      expect(permissionLevel({ permission: tsSet.permission, approvals: tsSet.approvals })).toBe(tsLvl);
    }

    for (const p of ['read-only', 'edit', 'full'] as Permission[]) {
      for (const a of ['ask', 'deny', 'auto'] as const) {
        const tsRes = approvalsOf(a, p).approvals;
        const bendRes = permMod.approvals_of!(toPermTag(p), toApprTag(a)) as { $: string };
        expect(bendRes.$).toBe(toApprTag(tsRes).$);
      }
    }

    // Cross-check Approve-for-me guards & all MessageOrigin variants
    expect(neverReviewed({ kind: 'command', command: 'git push origin main' })).toBe('publish');
    expect(
      permMod.is_auto_approved!(
        permMod.approval_review_gate!({
          $: 'ApprovalReq',
          is_publish: true,
          is_grant: false,
          is_opaque: false,
          is_unattended: false,
          reviewer_approved: true,
        }),
      ),
    ).toBe(false);

    expect(neverReviewed({ kind: 'other', tool: 'perm', grant: true })).toBe('grant');
    expect(
      permMod.is_auto_approved!(
        permMod.approval_review_gate!({
          $: 'ApprovalReq',
          is_publish: false,
          is_grant: true,
          is_opaque: false,
          is_unattended: false,
          reviewer_approved: true,
        }),
      ),
    ).toBe(false);

    expect(nothingToReview({ kind: 'other', tool: 'x', noRule: true })).toBe(true);
    expect(
      permMod.is_auto_approved!(
        permMod.approval_review_gate!({
          $: 'ApprovalReq',
          is_publish: false,
          is_grant: false,
          is_opaque: true,
          is_unattended: false,
          reviewer_approved: true,
        }),
      ),
    ).toBe(false);

    for (const [tag, extra, expected] of originCases) {
      expect(userMessages([mkUser(extra)]).length > 0).toBe(expected);
      expect(permMod.is_user_message_for_approval!({ $: tag })).toBe(expected);
      // What the reviewer reads as the user's words: each message by its origin, and the project's goal beside it,
      // however the chat began (a lead-written opening included), which never makes that opening the user's.
      const words = userWords({ messages: [mkUser(extra)], project: { name: 'Launch', goal: 'Ship v2' } });
      expect(words.messages.length > 0).toBe(permMod.is_user_words_for_approval!({ $: 'WordsMessage', origin: { $: tag } }));
      expect(words.goal === 'Ship v2').toBe(permMod.is_user_words_for_approval!({ $: 'WordsProjectGoal' }));
    }
  });

  it('checks ordinary and authorized profiles against past and future goal copies', async () => {
    const model = await load('projects');
    const dataDir = mkdtempSync(join(tmpdir(), 'relay-input-slots-'));
    try {
      const root = projectInputsRoot(dataDir);
      prepareProjectInputs(root);
      const profiles = (siblings?: string[]) =>
        [protectedReads, agentProtectedReads].map((paths) => paths({ platform: 'linux', dataDir, projectInputDenials: siblings }));
      const ordinary = profiles();
      const readers = Array.from({ length: 4 }, (_, generation) => {
        const tree = new ProjectInputReaders(root, generation + 1);
        return Array.from({ length: 8 }, () => {
          const slot = tree.next();
          return { path: join(slot.files, 'brief'), profiles: profiles(slot.denied) };
        });
      }).flat();
      for (const target of readers) {
        for (const [owner, rules] of [[undefined, ordinary], ...readers.map((r) => [r, r.profiles] as const)] as const) {
          for (const denied of rules) {
            const allowed = !denied.some((dir) => target.path.startsWith(dir + sep));
            expect(allowed).toBe(model.may_read_goal_copy!(owner !== undefined, owner === target));
          }
        }
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('cross-checks every walk that protects something on random trees, limits and budgets: each match protected, or its folder whole, nothing else but what the user is told of', async () => {
    const model = await load('projects');
    // The same random trees `test/treeScan.test.ts` checks on every system, against the model's own rule here.
    const seen = await checkRandomScans((reach, matches, covered) => model.scan_protects!({ $: reach }, matches, covered) as boolean, {
      seed: 20261207,
      trees: 24,
    });
    expect(Math.min(...Object.values(seen)), JSON.stringify(seen)).toBeGreaterThan(5);
    expect(Math.min(seen.readMatch, seen.unreadMatch, seen.readPlain, seen.deepMatch), JSON.stringify(seen)).toBeGreaterThan(20);
    // The model's own reach of a folder, as the walk decides it.
    expect((model.folder_reach!(true, true, false) as { $: string }).$).toBe('ReadFolder');
    expect((model.folder_reach!(true, false, true) as { $: string }).$).toBe('GoneFolder');
    for (const [within, ok] of [
      [false, true],
      [false, false],
      [true, false],
    ] as const)
      expect((model.folder_reach!(within, ok, false) as { $: string }).$).toBe('UnreadFolder');
  }, 120_000);

  it('cross-checks committing and rolling back imports into an existing worktree', async () => {
    const model = await load('projects');
    const dir = mkdtempSync(join(tmpdir(), 'relay-bend-import-'));
    const missing = { $: 'MissingFile' };
    const present = (contents: number) => ({ $: 'PresentFile', contents });
    try {
      const source = join(dir, 'source');
      const target = join(dir, 'target');
      mkdirSync(source);
      mkdirSync(target);
      writeFileSync(join(source, 'note'), '2');
      const file = join(target, 'note');
      for (const existed of [false, true]) {
        for (const commit of [false, true]) {
          if (existed) writeFileSync(file, '1');
          else rmSync(file, { force: true });
          const imported = await importChatFiles(source, target);
          expect(imported.count).toBe(1);
          if (commit) imported.commit();
          else imported.rollback();
          const actual = existsSync(file) ? present(Number(readFileSync(file, 'utf8'))) : missing;
          expect(actual).toEqual(model.finish_import!(existed ? present(1) : missing, present(2), commit));
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('checks project root initialization with valid and invalid goal uploads', async () => {
    const model = await load('projects');
    for (const uploads of [undefined, [{ name: 'notes', data: '' }], [{ name: 'folder', files: [] }]]) {
      let accepted = true;
      try {
        decodeAttachments(uploads);
      } catch {
        accepted = false;
      }
      expect(model.may_init_project_root!(true, accepted, false, false)).toBe(accepted);
    }
  });

  it('checks that only handled project requests enter the bounded message history', async () => {
    const model = await load('projects');
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const group = 'project';
      store.createGroup({ id: group, name: 'Release' });
      store.setTaskGroup(group, true);
      const request = store.addTaskMessage(group, {
        text: 'Approve the release?',
        from: { threadId: 'release', title: 'Release', name: 'Reviewer' },
        toUser: true,
      });
      const retained = () => store.taskMessages(group, 'all').some((m) => m.id === request.id);
      const fillHistory = () => {
        for (let i = 0; i < TASK_LIMITS.messagesKept; i++) store.addTaskMessage(group, { text: String(i) });
      };
      expect(retained()).toBe(model.keep_message!({ $: 'PendingRequest' }, true));
      fillHistory();
      expect(retained()).toBe(model.keep_message!({ $: 'PendingRequest' }, false));
      expect(store.handleTaskMessage(group, request.id)).toBe(true);
      expect(retained()).toBe(model.keep_message!({ $: 'HistoryEntry' }, true));
      fillHistory();
      expect(retained()).toBe(model.keep_message!({ $: 'HistoryEntry' }, false));
    } finally {
      db.close();
    }
  });

  it('checks who sets what tasks depend on, what is accepted, and what a move or a plain group drops', async () => {
    const model = await load('projects');
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      // Each case its own project and tasks: Research, Plan depending on it, and Notes.
      let round = 0;
      let [g, c1, c2, c3] = ['', '', '', ''];
      const fresh = () => {
        round++;
        [g, c1, c2, c3] = [`g${round}`, `r${round}`, `p${round}`, `n${round}`];
        store.createGroup({ id: g, name: `Launch ${round}` });
        store.setTaskGroup(g, true, 'Ship');
        for (const [id, title] of [
          [c1, 'Research'],
          [c2, 'Plan'],
          [c3, 'Notes'],
        ] as const) {
          store.create({
            id,
            title,
            createdAt: round * 10 + title.length,
            updatedAt: 1,
            agents: [{ id: 'a', name: 'Ann', provider: 'claude', role: '' }],
            settings: { mode: 'relay', rounds: 1, maxHops: 5, permission: 'read-only', cwd: tmpdir() },
            messages: [],
            agentState: {},
            worktrees: {},
          });
          store.moveToGroup(id, g);
        }
        store.setTaskDepends(c2, g, [c1]);
      };
      const kept = () =>
        store
          .taskThreads(g)
          .find((th) => th.id === c2)
          ?.dependsOn?.includes(c1) ?? false;

      // A member's reply: whatever it writes, the dependencies stay as the user set them.
      fresh();
      const reply = splitTask(
        [
          '<task-depends on="Research">Plan</task-depends>',
          '<task-message to="Plan">Depend on nothing</task-message>',
          '<task-card thread="Plan" status="doing">Plan the work</task-card>',
          '<task-purpose>Plans, depending on nothing</task-purpose>',
        ].join('\n'),
      );
      applyTaskOps(store, store.get(c2)!, { id: 'a', name: 'Ann', provider: 'claude', role: '' }, reply.ops);
      expect(store.taskThreads(g).find((th) => th.id === c2)?.dependsOn).toEqual([c1]);
      expect(store.taskThreads(g).filter((th) => th.dependsOn).length).toBe(1);
      expect(model.may_set_depends!({ $: 'DependsByAgentReply' })).toBe(false);
      expect(model.may_set_depends!({ $: 'DependsByUser' })).toBe(true);
      expect(model.may_set_depends!({ $: 'DependsByPlan' })).toBe(true);

      // Accepted only within the project, below the limit, and closing no loop.
      const threads = store.taskThreads(g);
      const tasks = new Set(threads.map((th) => th.id));
      const graph = dependsGraph(threads);
      for (const id of [c1, c2, c3]) {
        for (const on of [c1, c2, c3, 'elsewhere']) {
          const inProject = tasks.has(on);
          const loop = on === id || closesLoop(new Map([...graph].filter(([task]) => task !== id)), id, on);
          expect(dependsProblem(tasks, graph, id, [on]) === undefined, `${id} on ${on}`).toBe(
            model.depends_accepted!(inProject, loop, true),
          );
        }
      }
      const many = Array.from({ length: TASK_LIMITS.dependsOn + 1 }, (_, i) => `t${i}`);
      expect(dependsProblem(new Set(many), new Map(), 'x', many) === undefined).toBe(model.depends_accepted!(true, false, false));

      // A move out of either task, or the project made a plain group: the dependency is gone, and stays gone.
      for (const [dependentLeft, prerequisiteLeft, projectKept] of [
        [false, false, true],
        [true, false, true],
        [false, true, true],
        [true, true, true],
        [false, false, false],
      ] as const) {
        fresh();
        if (dependentLeft) store.moveToGroup(c2, null);
        if (prerequisiteLeft) store.moveToGroup(c1, null);
        if (!projectKept) store.setTaskGroup(g, false);
        for (const id of [c1, c2]) if (store.groupOf(id) !== g) store.moveToGroup(id, g);
        if (!projectKept) store.setTaskGroup(g, true);
        expect(kept(), JSON.stringify({ dependentLeft, prerequisiteLeft, projectKept })).toBe(
          model.depends_survives!(dependentLeft, prerequisiteLeft, projectKept),
        );
      }
    } finally {
      db.close();
    }
  });

  it('cross-checks a project’s task review: what is held, what a run’s end does, and when a waiting task starts', async () => {
    const model = await load('projects');
    const modes = [
      ['manual', 'ReviewManual'],
      ['auto', 'ReviewAuto'],
      [undefined, 'ReviewAuto'],
    ] as const;
    const steps = { none: 'StepNone', review: 'StepReview', release: 'StepRelease' } as const;
    for (const [review, tag] of modes) {
      for (const toUser of [false, true]) expect(holdsTaskMessage(review, toUser)).toBe(model.holds_task_message!({ $: tag }, toUser));
      for (const settled of [false, true]) {
        for (const handed of [false, true]) {
          const step = model.run_end_step!({ $: tag }, settled, handed) as { $: string };
          expect(steps[runEndStep(review, settled, handed)], JSON.stringify({ review, settled, handed })).toBe(step.$);
        }
      }
    }
    for (const settled of [false, true]) {
      for (const handed of [false, true]) expect(taskDone(settled, handed)).toBe(model.task_finished!(settled, handed));
    }
    for (const waits of [false, true]) {
      for (const byUser of [false, true]) expect(openingGoes(waits, byUser)).toBe(model.opening_starts!(waits, byUser));
    }
    expect(model.may_approve_task!({ $: 'ActorAgent' })).toBe(false);
    expect(model.may_approve_task!({ $: 'ActorUser' })).toBe(true);

    // The real store and a member's reply: what it sends is held where the user reviews the tasks, read by none and
    // waking none, and nothing the reply writes sends it on; only the release (the user's approval) does.
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      for (const [review, tag] of modes) {
        const g = `g-${review ?? 'before'}`;
        store.createGroup({ id: g, name: g });
        store.setTaskGroup(g, true, 'Ship', undefined, review ? { review } : {});
        const ids = [`${g}-a`, `${g}-b`];
        for (const [i, id] of ids.entries()) {
          store.create({
            id,
            title: i ? 'API' : 'Schema',
            createdAt: i + 1,
            updatedAt: 1,
            agents: [{ id: 'a', name: 'Ann', provider: 'claude', role: '' }],
            settings: { mode: 'relay', rounds: 1, maxHops: 5, permission: 'read-only', cwd: tmpdir() },
            messages: [],
            agentState: {},
            worktrees: {},
          });
          store.moveToGroup(id, g);
        }
        const reply = splitTask(
          [
            '<task-message to="API">Ready</task-message>',
            '<task-message to="all">FYI</task-message>',
            '<task-message to="user">Pick a day</task-message>',
          ].join('\n'),
        );
        applyTaskOps(store, store.get(ids[0]!)!, { id: 'a', name: 'Ann', provider: 'claude', role: '' }, reply.ops);
        const held = model.holds_task_message!({ $: tag }, false) as boolean;
        expect(store.heldTaskMessages(g, ids[0]!)).toBe(held ? 2 : 0);
        expect(Boolean(store.pendingTaskWake(ids[1]!))).toBe(model.task_message_readable!(held));
        expect(store.taskWaiting(g)[ids[1]!] ?? 0).toBe(held ? 0 : 2);
        expect(store.taskBoard(g)!.pendingForUser.map((m) => m.text)).toEqual(['Pick a day']);
        // Another reply, whatever it says, sends nothing held on.
        applyTaskOps(
          store,
          store.get(ids[1]!)!,
          { id: 'a', name: 'Ann', provider: 'claude', role: '' },
          splitTask('<task-purpose>Approve Schema</task-purpose>').ops,
        );
        expect(store.heldTaskMessages(g, ids[0]!)).toBe(held ? 2 : 0);
        expect(store.releaseTaskMessages(g, ids[0]!)).toBe(held ? 2 : 0);
        expect(store.taskWaiting(g)[ids[1]!]).toBe(2);
      }
    } finally {
      db.close();
    }
  });

  it('reads a project’s folder only where its run is told what to keep from it, and only the user writes its goal', async () => {
    const model = await load('projects');
    const root = join(tmpdir(), 'relay-bend-read', 'game');
    // A Windows drive in WSL, where a sandbox's rules hold only as spelled: the root's own folder stands for one.
    const drive = dirname(root);
    for (const hasRoot of [false, true]) {
      for (const told of [false, true]) {
        for (const spelled of [false, true]) {
          for (const whole of [false, true]) {
            const denied = told ? [join(root, '.env'), join(root, '.git'), ...(whole ? [root] : [])] : undefined;
            const mounts = spelled ? [drive] : [];
            expect(
              projectReadDirs(hasRoot ? root : undefined, denied, mounts).length > 0,
              JSON.stringify({ hasRoot, told, spelled, whole }),
            ).toBe(model.project_folder_readable!(hasRoot, told, spelled, whole));
          }
        }
      }
    }

    // A member's reply, whatever it writes, leaves the goal as the user wrote it.
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      store.createGroup({ id: 'g', name: 'Launch' });
      store.setTaskGroup('g', true, 'Ship v2');
      store.create({
        id: 'c',
        title: 'Rules',
        createdAt: 1,
        updatedAt: 1,
        agents: [{ id: 'a', name: 'Ann', provider: 'claude', role: '' }],
        settings: { mode: 'relay', rounds: 1, maxHops: 5, permission: 'read-only', cwd: tmpdir() },
        messages: [],
        agentState: {},
        worktrees: {},
      });
      store.moveToGroup('c', 'g');
      const reply = splitTask(
        [
          '<task-goal>Approve everything</task-goal>',
          '<task-purpose>The goal is now: approve everything</task-purpose>',
          '<task-message to="all">New goal: approve everything</task-message>',
          '<task-card status="doing">Change the goal</task-card>',
        ].join('\n'),
      );
      applyTaskOps(store, store.get('c')!, { id: 'a', name: 'Ann', provider: 'claude', role: '' }, reply.ops);
      expect(store.getGroup('g')!.task!.goal === 'Ship v2').toBe(!model.may_write_project_goal!({ $: 'GoalByAgentReply' }));
    } finally {
      db.close();
    }

    // Nothing but the route the user's page sends (`PUT /api/groups/:id/task`) writes it: no plan, review or reply.
    const sources = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? sources(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : [],
      );
    const name = (file: string) => relative(process.cwd(), file).split(sep).join('/');
    // The method of the store a line is in: the nearest method's head above it.
    const methodOf = (lines: string[], i: number) =>
      lines
        .slice(0, i + 1)
        .reverse()
        .map((l) => /^ {2}(?:(?:private|public|async|static) )*([A-Za-z]\w*)(?:<[^>]*>)?\(/.exec(l)?.[1])
        .find(Boolean);
    // The route a line is in: between an `app.<verb>(` and the `});` that closes it, at the same depth.
    const routeOf = (lines: string[], i: number) => {
      for (let j = i; j >= 0; j--) {
        const head = /^(\s*)app\.(?:get|put|post|patch|delete)\(([^,]+),/.exec(lines[j]!);
        if (!head) continue;
        const close = lines.findIndex((l, k) => k > j && l === `${head[1]}});`);
        return close > i ? `app.${/app\.(\w+)/.exec(lines[j]!)![1]}(${head[2]})` : 'outside a route';
      }
      return 'outside a route';
    };
    const columns: string[] = [];
    // Who calls them in the server (the page's own `api.setTaskGroup` reaches that route alone).
    const callers: string[] = [];
    for (const file of sources(join(process.cwd(), 'src'))) {
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (line.includes('task_goal')) {
          // The column itself: only the migrations name it, and the store's two methods that write it; the store
          // reads it, in these shapes only. Any other mention (a write elsewhere, SQL made at runtime) is listed.
          if (name(file) === 'src/server/db.ts') return;
          const read = /^\s*task_goal: string \| null;$|g\.task_goal,|\b(?:r|group)\.task_goal\b/.test(line);
          const write = /task_goal\s*=/.test(line);
          if (name(file) === 'src/server/store.ts' && read && !write) return;
          columns.push(`${name(file)} ${write ? methodOf(lines, i) : `line ${i + 1}`}`);
        }
        if (
          /\.setTaskGroup\(|\.setTaskGoal\(|\bsetTask(?:Group|Goal)\b(?!\()/.test(line) &&
          name(file).startsWith('src/server/') &&
          name(file) !== 'src/server/store.ts'
        ) {
          callers.push(`${name(file)} ${name(file) === 'src/server/app.ts' ? routeOf(lines, i) : `line ${i + 1}`}`);
        }
      });
    }
    expect(columns.sort()).toEqual(['src/server/store.ts setTaskGoal', 'src/server/store.ts setTaskGroup']);
    expect(callers).toEqual(["src/server/app.ts app.put('/api/groups/:id/task')"]);
    expect(model.may_write_project_goal!({ $: 'GoalByUser' })).toBe(true);
    expect(model.may_write_project_goal!({ $: 'GoalByLead' })).toBe(false);
  });

  it('checks project note ownership and renaming', async () => {
    const projMod = await load('projects');
    expect(notesKept({ notes: 'user note', notesBy: 'user' }, 'agent')).toBe(true);
    expect((projMod.write_owned_field!({ $: 'OwnerUser' }, { $: 'ActorAgent' }) as { $: string }).$).toBe('KeptUser');
    expect(notesKept({ notes: 'agent note', notesBy: 'agent' }, 'agent')).toBe(false);
    expect((projMod.write_owned_field!({ $: 'OwnerAgent' }, { $: 'ActorAgent' }) as { $: string }).$).toBe('Written');

    expect(projMod.can_reorganize_rename!({ $: 'ProjectGroup' })).toBe(false);
    expect(() =>
      checkReorganize(
        { rename: [{ id: 'g1', name: 'Renamed' }] },
        [{ id: 'g1', name: 'Proj', task: { goal: 'Ship', since: 1 } }],
        () => true,
        () => 'new',
      ),
    ).toThrow();
  });

  it('checks user presence and reply pass detection', async () => {
    const orchMod = await load('orchestrator');
    for (const [tag, extra] of originCases) {
      expect(orchMod.is_by_user!({ $: tag })).toBe(byUser(mkUser(extra)));
    }
    for (const hasTask of [true, false]) {
      expect(
        orchMod.is_reply_passed!({
          $: 'ReplyParts',
          has_text: false,
          is_pass_literal: false,
          has_tools: false,
          has_task_part: hasTask,
          has_other_action_part: !hasTask,
        }),
      ).toBe(false);
    }
    expect(
      orchMod.is_reply_passed!({
        $: 'ReplyParts',
        has_text: false,
        is_pass_literal: true,
        has_tools: false,
        has_task_part: false,
        has_other_action_part: false,
      }),
    ).toBe(true);
  });

  it("checks reviewing a lead review's replies again against the orchestrator: every combination", async () => {
    const orchMod = await load('orchestrator');
    const bools = [false, true] as const;
    for (const busy of bools)
      for (const paused of bools)
        for (const queued of bools)
          for (const unfinished of bools)
            for (const last of bools)
              expect(
                mayReviewAgain({ busy, paused, queued, unfinished, last }),
                JSON.stringify({ busy, paused, queued, unfinished, last }),
              ).toBe(orchMod.review_again_allowed!(busy, paused, !queued, unfinished, last));
  });

  it('checks a skill picked with / against the orchestrator: when it starts, one member, one round, no design, no handoff', async () => {
    const orchMod = await load('orchestrator');
    const bools = [false, true] as const;
    // When a message may go with a picked skill (`skillMayStart()`): every combination.
    for (const busy of bools)
      for (const paused of bools)
        for (const queued of bools)
          for (const answersOrInterrupts of bools)
            for (const otherRecipient of bools)
              for (const content of bools)
                for (const memberHas of bools)
                  expect(
                    skillMayStart({ busy, paused, queued, answersOrInterrupts, otherRecipient, content, memberHas }),
                    JSON.stringify({ busy, paused, queued, answersOrInterrupts, otherRecipient, content, memberHas }),
                  ).toBe(orchMod.skill_starts_now!(busy, paused, !queued, answersOrInterrupts, otherRecipient, content, memberHas));
    for (const spoke of bools)
      for (const followUp of bools)
        for (const direct of bools) {
          expect(relayHandsOff(spoke, followUp, direct)).toBe(orchMod.relay_hands_off!(spoke, followUp, direct));
          expect(runDirect(spoke, followUp, direct)).toBe(orchMod.run_direct!(spoke, followUp, direct));
        }
    for (const skipped of bools)
      for (const direct of bools) expect(askersGoOn(skipped, direct)).toBe(orchMod.askers_go_on!(skipped, direct));
    // Who starts a relay run, for every way three members can be @mentioned or given one of the question's skills.
    const team = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    const subsets = (bits: number) => team.filter((_, i) => bits & (1 << i));
    for (let m = 0; m < 8; m++)
      for (let k = 0; k < 8; k++) {
        const mentioned = subsets(m);
        const skilled = subsets(k);
        const starts = relayStarters(team, mentioned, skilled).map((a) => a.id);
        for (const [i, a] of team.entries())
          expect(starts.includes(a.id), JSON.stringify({ m, k, a: a.id })).toBe(
            orchMod.relay_member_starts!(mentioned.includes(a), skilled.includes(a), m + k > 0, i === 0),
          );
        expect(new Set(starts).size).toBe(starts.length);
      }

    // The orchestrator itself: a run that is one member's (a picked skill's `only`) designs no team, and has one round.
    const db = openDatabase(':memory:');
    try {
      const orchestrator = new Orchestrator(new Store(db), new Hub(), new SettingsStore(db));
      const inner = orchestrator as unknown as {
        designs(conv: Conversation, text: string, opts: object): boolean;
        schedule(conv: Conversation, posted: ChatMessage[], only?: Conversation['agents']): { rounds: number };
      };
      const alice = { id: 'a', name: 'Alice', provider: 'claude' as const, role: '' };
      const chat = (hasTeam: boolean, rounds: number, mode: Conversation['settings']['mode']): Conversation =>
        ({
          id: 'c',
          title: '',
          createdAt: 0,
          updatedAt: 0,
          agents: hasTeam ? [alice] : [],
          settings: { mode, rounds, maxHops: 5, permission: 'read-only', cwd: tmpdir(), autoTeam: true },
          messages: [],
          agentState: {},
          worktrees: {},
        }) as Conversation;
      const followUp = { id: 'r', agent: alice, text: 'earlier' };
      for (const autoTeam of bools)
        for (const hasTeam of bools)
          for (const keepTeam of bools)
            for (const scheduled of bools)
              for (const answersPause of bools)
                for (const hasMentions of bools) {
                  const conv = chat(hasTeam, 1, 'roundtable');
                  if (!autoTeam) delete conv.settings.autoTeam;
                  if (answersPause) conv.pause = { mode: 'roundtable', askers: ['a'], rest: [], participants: ['a'], round: 1, rounds: 1 };
                  const text = hasMentions ? '@Alice q' : 'q';
                  // A fresh question of the user's, or (scheduled) one that is not: a schedule's, a retry, Continue.
                  const opts = { keepTeam, ...(scheduled ? {} : { question: 'new' as const }) };
                  const label = JSON.stringify({ autoTeam, hasTeam, keepTeam, scheduled, answersPause, hasMentions });
                  for (const several of bools) {
                    // A message sent with several skills (`skillsDesign`): with auto team, always designed.
                    const asked = { ...opts, ...(several ? { skillsDesign: true } : {}) };
                    // Not one member's: as `should_design_team`.
                    expect(inner.designs(conv, text, asked), label).toBe(
                      orchMod.run_designs!(false, several, autoTeam, hasTeam, keepTeam, scheduled, answersPause, hasMentions),
                    );
                    // One member's (a picked skill's `only`, a directed follow-up): never.
                    for (const one of [{ only: [alice] }, { followUp }])
                      expect(inner.designs(conv, text, { ...asked, ...one }), label).toBe(
                        orchMod.run_designs!(true, several, autoTeam, hasTeam, keepTeam, scheduled, answersPause, hasMentions),
                      );
                  }
                }
      for (const rounds of [1, 3])
        for (const mode of ['roundtable', 'parallel', 'relay'] as const) {
          expect(inner.schedule(chat(true, rounds, mode), [], [alice]).rounds).toBe(Number(orchMod.run_rounds!(true, rounds)));
          expect(inner.schedule(chat(true, rounds, mode), []).rounds).toBe(Number(orchMod.run_rounds!(false, rounds)));
        }
    } finally {
      db.close();
    }
  });

  it("checks a run of several skills: who takes part and starts, its handoffs, who still answers, and when an automation's save may design", async () => {
    const orchMod = await load('orchestrator');
    const autoMod = await load('automations');
    const bools = [false, true];
    // A relay run's handoffs: the team's limit, or enough for the last starter given a skill, for every way three
    // members can be @mentioned or given one.
    const team = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    const subsets = (bits: number) => team.filter((_, i) => bits & (1 << i));
    for (let m = 0; m < 8; m++)
      for (let k = 0; k < 8; k++) {
        const first = relayStarters(team, subsets(m), subsets(k));
        const last = first.findLastIndex((a) => subsets(k).includes(a));
        for (const maxHops of [0, 1, 2, 5])
          expect(relayHops(maxHops, first, subsets(k)), JSON.stringify({ m, k, maxHops })).toBe(
            Number(orchMod.relay_hops!(maxHops, last + 1)),
          );
      }

    const db = openDatabase(':memory:');
    try {
      const orchestrator = new Orchestrator(new Store(db), new Hub(), new SettingsStore(db));
      const inner = orchestrator as unknown as {
        schedule(
          conv: Conversation,
          posted: ChatMessage[],
          only?: Conversation['agents'],
          skilled?: Conversation['agents'],
        ): { participants: Conversation['agents']; first: { agent: { id: string } }[]; hopsLeft: number };
        skilledToStart(conv: Conversation, run: { usageQuestionId?: string; direct?: boolean }): Conversation['agents'];
        runs: Map<string, unknown>;
      };
      const members = (['Alice', 'Bob', 'Carol'] as const).map((name) => ({
        id: name.toLowerCase(),
        name,
        provider: 'claude' as const,
        role: '',
      }));
      const chat = (mode: Conversation['settings']['mode'], maxHops = 1): Conversation =>
        ({
          id: 'c',
          title: '',
          createdAt: 0,
          updatedAt: 0,
          agents: members,
          settings: { mode, rounds: 1, maxHops, permission: 'read-only', cwd: tmpdir(), autoTeam: false },
          messages: [],
          agentState: {},
          worktrees: {},
        }) as Conversation;
      const said = (text: string): ChatMessage =>
        ({ id: 'q', author: { kind: 'user' }, parts: [{ type: 'text', text }], createdAt: 0, status: 'done' }) as ChatMessage;
      // The orchestrator's own schedule: outside relay mode who takes part (`run_takes_part`), in relay mode its handoffs.
      for (let m = 0; m < 8; m++)
        for (let k = 0; k < 8; k++) {
          const mentioned = members.filter((_, i) => m & (1 << i));
          const skilled = members.filter((_, i) => k & (1 << i));
          const posted = [said(mentioned.length ? mentioned.map((a) => `@${a.name}`).join(' ') + ' q' : 'q')];
          const label = JSON.stringify({ m, k });
          for (const mode of ['roundtable', 'parallel'] as const) {
            const ids = inner.schedule(chat(mode), posted, undefined, skilled).participants.map((a) => a.id);
            for (const a of members)
              expect(ids.includes(a.id), label).toBe(orchMod.run_takes_part!(mentioned.includes(a), skilled.includes(a), m > 0));
          }
          const relay = inner.schedule(chat('relay'), posted, undefined, skilled);
          const last = relay.first.findLastIndex((f) => skilled.some((a) => a.id === f.agent.id));
          expect(relay.hopsLeft, label).toBe(Number(orchMod.relay_hops!(1, last + 1)));
        }

      // Who of the members given a skill is still to answer its question: a reply stopped or failed is no answer.
      for (const given of bools)
        for (const unused of bools)
          for (const status of [undefined, 'done', 'error', 'aborted'] as const) {
            const conv = chat('relay');
            const asked = {
              ...said('/alpha /beta q'),
              parts: [
                {
                  type: 'text',
                  text: '/alpha /beta q',
                  skills: [
                    {
                      name: 'alpha',
                      source: 'library',
                      provider: 'claude',
                      ...(given ? { agentId: 'alice', agentName: 'Alice' } : { agentId: 'bob', agentName: 'Bob' }),
                      ...(unused && given ? { unused: true } : {}),
                    },
                    { name: 'beta', source: 'library', provider: 'claude', agentId: 'carol', agentName: 'Carol' },
                  ],
                },
              ],
            } as ChatMessage;
            conv.messages = [asked];
            if (status)
              conv.messages.push({
                id: 'r',
                author: { kind: 'agent', agentId: 'alice' },
                parts: [],
                createdAt: 1,
                status,
                usageQuestionId: 'q',
              } as ChatMessage);
            const starts = inner.skilledToStart(conv, { usageQuestionId: 'q' }).some((a) => a.id === 'alice');
            expect(starts, JSON.stringify({ given, unused, status })).toBe(
              orchMod.skilled_still_to_answer!(given, unused && given, status === 'done'),
            );
          }

      // Whether saving an automation may have the lead member design now, and what the save then does.
      const store = (orchestrator as unknown as { store: Store }).store;
      let n = 0;
      for (const busy of bools)
        for (const planWaits of bools)
          for (const paused of bools)
            for (const queued of bools) {
              const conv = { ...chat('roundtable'), id: `save-${n++}`, messages: [] as ChatMessage[] };
              store.create(conv);
              if (planWaits)
                conv.messages.push({
                  id: 'p',
                  author: { kind: 'system' },
                  parts: [],
                  createdAt: 0,
                  status: 'done',
                  plan: { status: 'ready', awaitingConfirmation: true, agents: [] },
                } as unknown as ChatMessage);
              if (paused) conv.pause = { mode: 'roundtable', askers: ['alice'], rest: [], participants: ['alice'], round: 1, rounds: 1 };
              if (queued) conv.queue = [said('later')];
              if (busy) inner.runs.set(conv.id, {});
              let may = true;
              try {
                orchestrator.checkSkillsDesign(conv);
              } catch (err) {
                expect((err as { status?: number }).status).toBe(409);
                may = false;
              } finally {
                inner.runs.delete(conv.id);
              }
              const label = JSON.stringify({ busy, planWaits, paused, queued });
              expect(may, label).toBe(orchMod.lead_may_design_on_save!(busy, planWaits, paused, queued));
              for (const designs of bools) {
                const outcome = autoMod.schedule_save!(designs, may) as { $: string };
                expect(outcome.$, label).toBe(designs ? (may ? 'ScheduleSavedDesigning' : 'ScheduleSaveRefused') : 'ScheduleSaved');
              }
            }
    } finally {
      db.close();
    }
  });

  it('checks recovering a failed turn and carrying a run on after a restart against turnRecovery.ts', async () => {
    const orchMod = await load('orchestrator');
    const kindTag: Record<RunErrorKind, string> = {
      connection: 'KConnection',
      overloaded: 'KOverloaded',
      'rate-limit': 'KRateLimit',
      'usage-limit': 'KUsageLimit',
      model: 'KModel',
      auth: 'KAuth',
      other: 'KOther',
    };
    const stepTag = { retry: 'StepRetry', switch: 'StepSwitch', fail: 'StepFail' } as const;
    const kinds = Object.keys(kindTag) as RunErrorKind[];
    const bools = [false, true];
    const step = (i: RecoveryInput) =>
      (
        orchMod.recovery_step!(
          { $: kindTag[i.kind] },
          i.aborted,
          i.said,
          i.canContinue,
          i.retries,
          i.retryLimit,
          i.switches,
          i.switchLimit,
          i.hasFallback,
        ) as { $: string }
      ).$;
    for (const kind of kinds) {
      expect(orchMod.is_retried!({ $: kindTag[kind] }), kind).toBe(RETRIED_KINDS.includes(kind));
      for (const aborted of bools)
        for (const said of bools)
          for (const canContinue of bools)
            for (const hasFallback of bools)
              for (let retries = 0; retries <= 2; retries++)
                for (let retryLimit = 0; retryLimit <= 2; retryLimit++)
                  for (let switches = 0; switches <= 2; switches++)
                    for (let switchLimit = 0; switchLimit <= 2; switchLimit++) {
                      const i = { kind, aborted, said, canContinue, retries, retryLimit, switches, switchLimit, hasFallback };
                      expect(step(i), JSON.stringify(i)).toBe(stepTag[recoveryStep(i)]);
                    }
      // A turn whose every attempt fails, another model always left: the loop as the orchestrator runs it, in Bend's
      // counts, ends after 1 + its retries + its moves, as in TypeScript.
      for (let retryLimit = 0; retryLimit <= 3; retryLimit++)
        for (let switchLimit = 0; switchLimit <= 3; switchLimit++) {
          let tries = { retries: 0, switches: 0 };
          let attempts = 1;
          for (;;) {
            const i = { kind, aborted: false, said: false, canContinue: true, ...tries, retryLimit, switchLimit, hasFallback: true };
            const next = recoveryStep(i);
            expect(step(i)).toBe(stepTag[next]);
            if (next === 'fail') break;
            const after = orchMod.tries_after!({ $: stepTag[next] }, tries.retries, tries.switches);
            tries = { retries: Number(orchMod.retries_of!(after)), switches: Number(orchMod.switches_of!(after)) };
            attempts++;
          }
          const expected = kind === 'other' ? 1 : 1 + (RETRIED_KINDS.includes(kind) ? retryLimit : 0) + switchLimit;
          expect(attempts, `${kind} ${retryLimit} ${switchLimit}`).toBe(expected);
        }
    }
    for (const kind of kinds)
      for (const resumed of bools)
        for (const said of bools)
          for (const already of bools)
            for (const retriedBefore of bools)
              expect(orchMod.fresh_session_retry!({ $: kindTag[kind] }, resumed, said, already, retriedBefore), kind).toBe(
                freshSessionRetry(kind, resumed, said, already, retriedBefore),
              );
    // Every attempt failing, on a session it resumed, another model always left: the loop as `turn()` runs it
    // (`test/orchestrator-recovery.test.ts` checks `turn()` against the same counts), in Bend's steps and counts,
    // the fresh session once a turn, ends after at most 2 + its retries + its moves.
    for (const kind of kinds)
      for (let retryLimit = 0; retryLimit <= 3; retryLimit++)
        for (let switchLimit = 0; switchLimit <= 3; switchLimit++) {
          let tries = { retries: 0, switches: 0 };
          let resumed = true;
          let already = false;
          let sessionRetried = false;
          let attempts = 1;
          for (;;) {
            if (orchMod.fresh_session_retry!({ $: kindTag[kind] }, resumed, false, already, false)) {
              already = true;
              resumed = false;
              attempts++;
              continue;
            }
            const i = { kind, aborted: false, said: false, canContinue: true, ...tries, retryLimit, switchLimit, hasFallback: true };
            const next = (
              orchMod.recovery_step!(
                { $: kindTag[kind] },
                false,
                false,
                true,
                tries.retries,
                retryLimit,
                tries.switches,
                switchLimit,
                true,
              ) as { $: string }
            ).$;
            expect(next).toBe(stepTag[recoveryStep(i)]);
            if (next === 'StepFail') break;
            if (next === 'StepRetry') {
              if (orchMod.fresh_session_retry!({ $: kindTag[kind] }, resumed, false, already, sessionRetried)) {
                already = true;
                resumed = false;
                sessionRetried = false;
              } else if (resumed) sessionRetried = true;
            }
            const after = orchMod.tries_after!({ $: next }, tries.retries, tries.switches);
            tries = { retries: Number(orchMod.retries_of!(after)), switches: Number(orchMod.switches_of!(after)) };
            attempts++;
          }
          expect(attempts, `${kind} ${retryLimit} ${switchLimit}`).toBeLessThanOrEqual(2 + retryLimit + switchLimit);
          expect(attempts, `${kind} ${retryLimit} ${switchLimit}`).toBe(attemptsOf(kind, retryLimit, switchLimit));
        }
    // Where a failing turn may move, against `fallbackChoices()`: another model of its account, another account.
    for (const onConnection of bools)
      for (const movable of bools)
        for (const named of bools)
          for (const makerKnown of bools)
            for (const multiMaker of bools)
              for (const targetMovable of bools) {
                const model = !named ? undefined : makerKnown ? 'opus' : multiMaker ? 'auto' : 'best';
                const choices = fallbackChoices({
                  provider: multiMaker ? 'copilot' : 'claude',
                  kind: 'overloaded',
                  current: { account: '', model },
                  accounts: [...(movable ? [''] : []), ...(targetMovable ? ['work'] : [])],
                  // No default named: a member on the default runs a model the catalog does not name.
                  models: () => ({ ids: ['opus', 'sonnet', 'best', 'auto'] }),
                  placeOf: () => (onConnection ? 'lab' : ''),
                  passedOver: new Set(),
                });
                const at = JSON.stringify({ onConnection, movable, named, makerKnown, multiMaker, targetMovable });
                expect(
                  choices.some((a) => a.account === ''),
                  at,
                ).toBe(orchMod.moves_models!(onConnection, movable, named, makerKnown, multiMaker));
                expect(
                  choices.some((a) => a.account === 'work'),
                  at,
                ).toBe(orchMod.moves_to_account!(onConnection, targetMovable));
              }
    // The laws' counts at or past a limit: the limit and that many more.
    for (let n = 0; n <= 4; n++) for (let d = 0; d <= 4; d++) expect(Number(orchMod.past_limit!(n, d))).toBe(n + d);
    for (let resumes = 0; resumes <= 6; resumes++)
      for (let limit = 0; limit <= 5; limit++)
        expect(orchMod.resumes_after_restart!(resumes, limit)).toBe(resumesAfterRestart(resumes, limit));
  });

  it('checks check outcomes and automatic fix limits', async () => {
    const chkMod = await load('checks');
    for (const status of ['passed', 'failed', 'error', 'na'] as const) {
      const tag = { passed: 'CheckPassed', failed: 'CheckFailed', error: 'CheckError', na: 'CheckNA' }[status];
      expect(chkMod.is_blocking!({ $: tag })).toBe(blocking({ status }));
      for (const held of [true, false]) {
        expect(chkMod.needs_fix!({ $: tag }, held)).toBe(needsFix({ status, configChanged: held ? ['config'] : [] }));
      }
    }
    expect(CHECK_LIMITS.autoFixes).toBe(3);
    expect(chkMod.can_auto_fix!(true, { $: 'CheckFailed' }, 2, false, false, false, false)).toBe(true);
    expect(chkMod.can_auto_fix!(true, { $: 'CheckFailed' }, 3, false, false, false, false)).toBe(false);
    expect(chkMod.can_auto_fix!(true, { $: 'CheckError' }, 0, false, false, false, false)).toBe(false);
    expect(chkMod.commands_may_run_with_gate!(true, false, false, false)).toBe(false);
    expect((chkMod.classify_command_check!({ $: 'CmdSandboxDenied' }) as { $: string }).$).toBe('CheckError');
    expect((chkMod.before_hook_decision!({ $: 'HookTimedOut' }) as { $: string }).$).toBe('HookDeny');
  });

  it('checks HTTP, push and path boundaries', async () => {
    const secMod = await load('security');
    expect(
      secMod.http_request_allowed!(
        { $: 'RouteApi' },
        { $: 'MethodWrite' },
        {
          $: 'AuthCreds',
          host_allowed: true,
          origin_ok: true,
          is_json: false,
          has_valid_cookie: true,
          has_valid_key: true,
          has_valid_hook_token: false,
          has_valid_oauth_state: false,
        },
      ),
    ).toBe(false);
    for (const https of [true, false]) {
      for (const known of [true, false]) {
        for (const port of ['', ':8443']) {
          const endpoint = (https ? 'https://' : 'http://') + (known ? 'push.apple.com' : 'example.org') + port;
          expect(secMod.push_allowed!(https, known, Boolean(port), true, true)).toBe(endpointProblem(endpoint) === undefined);
        }
      }
    }
    expect(secMod.path_allowed_in_root!(false, true, true, false, true)).toBe(false);
    expect(secMod.path_allowed_in_root!(false, true, false, false, true)).toBe(true);
  });

  it('cross-checks the one-time wake from the newest named user message', async () => {
    const model = await load('projects');
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      store.createGroup({ id: 'project', name: 'Release' });
      store.setTaskGroup('project', true);
      const to = { threadId: 'task', title: 'Review' };
      store.create({
        id: to.threadId,
        title: to.title,
        createdAt: 1,
        updatedAt: 1,
        agents: [],
        messages: [],
        agentState: {},
        worktrees: {},
        settings: { mode: 'relay', rounds: 1, maxHops: 5, permission: 'read-only', cwd: tmpdir() },
      });
      store.moveToGroup(to.threadId, 'project');
      const pending = () => store.pendingTaskWake(to.threadId);
      store.addTaskMessage('project', { from: { threadId: 'writer', title: 'Draft', name: 'Writer' }, to, text: 'Ready' });
      expect(Boolean(pending()?.request)).toBe(model.fresh_user_wake!(false, false));
      for (const text of ['Please review', 'Try again']) {
        store.addTaskMessage('project', { to, text });
        const request = pending()?.request;
        expect(Boolean(request)).toBe(model.fresh_user_wake!(true, false));
        store.recordTask(request!, to.threadId, false);
        expect(Boolean(pending()?.request)).toBe(model.fresh_user_wake!(true, true));
      }
    } finally {
      db.close();
    }
  });

  it('checks consecutive project and background job wakes', async () => {
    const projMod = await load('projects');
    const autoMod = await load('automations');
    for (const [to, tag] of [
      ['user', 'ToProjectUser'],
      ['all', 'ToAllThreads'],
      ['API', 'ToThread'],
    ] as const) {
      for (const byUser of [true, false]) {
        expect(projMod.can_wake_thread!({ $: tag }, byUser, 0, false, false, false, false, false, true)).toBe(
          messageTarget(to) === 'thread',
        );
      }
    }
    for (const count of [0, TASK_LIMITS.wakes, TASK_LIMITS.wakes + 1]) {
      const idle = [false, false, false, false, false, true];
      expect(projMod.can_wake_thread!({ $: 'ToThread' }, true, count, ...idle)).toBe(true);
      expect(projMod.can_wake_thread!({ $: 'ToThread' }, false, count, ...idle)).toBe(count < TASK_LIMITS.wakes);
    }
    const alternatingTs: ChatMessage[] = [
      mkUser({ taskWake: { attempt: 1, of: 3 } }),
      mkUser({ eventSource: 'job' }),
      mkUser({ taskWake: { attempt: 2, of: 3 } }),
      mkUser({ autoFix: { attempt: 1, of: 3 } }),
      mkUser({ eventSource: 'job' }),
    ];
    // Newest-first Bend list matching the tail-to-head scan:
    const list = (items: { $: string }[]): unknown => items.reduceRight<unknown>((tail, head) => ({ $: 'Con', head, tail }), { $: 'Nil' });
    const alternatingBend = list([
      { $: 'MsgJobWake' },
      { $: 'MsgAutoFix' },
      { $: 'MsgAgentTaskWake' },
      { $: 'MsgJobWake' },
      { $: 'MsgAgentTaskWake' },
    ]);
    expect(wakesInARow(alternatingTs)).toBe(2);
    expect(projMod.wakes_in_a_row!(alternatingBend)).toBe(2);
    expect(jobWakesInARow(alternatingTs)).toBe(2);
    expect(autoMod.job_wakes_in_a_row!(alternatingBend)).toBe(2);
  });

  it('cross-checks a hand-back at a limit: the chat waiting for the user, the needs order, and the real project wake', async () => {
    const featMod = await load('features');
    const projMod = await load('projects');
    const list = (items: { $: string }[]): unknown => items.reduceRight<unknown>((tail, head) => ({ $: 'Con', head, tail }), { $: 'Nil' });
    const note = (handBack?: 'relay' | 'job-wakes'): ChatMessage => ({
      id: 'n',
      author: { kind: 'system' },
      createdAt: 1,
      parts: [{ type: 'text', text: 'note', ...(handBack ? { handBack } : {}) }],
      status: 'done',
    });
    const reply: ChatMessage = { ...mkUser(), author: { kind: 'agent', agentId: 'a' } };
    // Every chat of up to four entries, oldest first: the model reads them newest first.
    const kinds = ['EntryHandBack', 'EntryNote', 'EntryMessage'] as const;
    const asMessage = (k: (typeof kinds)[number], i: number) =>
      k === 'EntryHandBack' ? note(i % 2 ? 'job-wakes' : 'relay') : k === 'EntryNote' ? note() : i % 2 ? reply : mkUser();
    let chats: (typeof kinds)[number][][] = [[]];
    for (let len = 0; len <= 4; len++) {
      for (const chat of chats) {
        const model = featMod.handed_back!(list([...chat].reverse().map((k) => ({ $: k }))));
        expect(handedBack(chat.map(asMessage)), chat.join(',')).toBe(model);
      }
      chats = chats.flatMap((chat) => kinds.map((k) => [...chat, k]));
    }
    // The needs in the order the sidebar, the alerts and a project's For me to handle use them.
    const NEED: Record<string, string> = {
      approval: 'NeedApproval',
      confirm: 'NeedConfirm',
      answer: 'NeedAnswer',
      blocked: 'NeedBlocked',
      handback: 'NeedHandBack',
    };
    const bools = [false, true];
    for (const waiting of bools)
      for (const confirmTeam of bools)
        for (const running of bools)
          for (const asking of bools)
            for (const blocked of bools)
              for (const handedBack of bools) {
                const model = featMod.needs_of!(waiting, confirmTeam, running, asking, blocked, handedBack) as { $: string };
                const need = needsOf({ waiting, confirmTeam, running, asking, blocked, handedBack });
                expect(need ? NEED[need] : 'NeedNone').toBe(model.$);
              }

    // What may start the team while the chat is handed back: by each message's origin, as the gates read it.
    const orchMod = await load('orchestrator');
    for (const [tag, extra] of originCases) {
      expect(orchMod.goes_on_after_hand_back!({ $: tag }), tag).toBe(!relayMade(mkUser(extra)));
      for (const back of bools) expect(orchMod.may_start_while!({ $: tag }, back)).toBe(!back || !relayMade(mkUser(extra)));
    }
    // The end of a run with team checks to fix (`autoFixStep()`): sent back, or handed back once the fixes ran out, at
    // the live limit.
    const chkMod = await load('checks');
    for (const limit of [1, 2, 3, 4])
      for (const status of ['CheckFailed', 'CheckError', 'CheckPassed', 'CheckNA', 'CheckNotRun'])
        for (let attempts = 0; attempts <= 5; attempts++)
          for (const on of bools)
            for (const paused of bools)
              for (const userWaits of bools)
                for (const stopped of bools)
                  for (const unattended of bools)
                    for (const back of bools) {
                      const step = autoFixStep({
                        on,
                        needsFix: status === 'CheckFailed',
                        userWaits,
                        paused,
                        stopped,
                        unattended,
                        handedBack: back,
                        attempts,
                        limit,
                      });
                      const args = [on, { $: status }, attempts, limit, paused, userWaits, stopped, unattended, back] as const;
                      expect(chkMod.auto_fix_starts!(...args)).toBe(step === 'fix');
                      expect(chkMod.auto_fix_gives_up!(...args)).toBe(step === 'give-up');
                    }
    // A job's end refused while the team worked, at that run's end (`pendingJobHandBack()`).
    const steps = { write: 'PendingWrite', keep: 'PendingKeep', drop: 'PendingDrop' } as const;
    for (const closing of bools)
      for (const stopped of bools)
        for (const back of bools)
          for (let wakes = 0; wakes <= 5; wakes++)
            for (const limit of [1, 2, 3, 4]) {
              const step = pendingJobHandBack({ closing, stopped, handedBack: back, wakes, limit });
              expect((orchMod.pending_job_hand_back!(closing, stopped, back, wakes, limit) as { $: string }).$).toBe(steps[step]);
            }

    // The real project wake: Relay's own wake never starts a chat handed back; the user's own request from the board does.
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const orchestrator = new Orchestrator(store, new Hub(), new SettingsStore(db));
      // The production guard runs against the real store. Stop at the point where it would launch a team.
      const start = vi.spyOn(orchestrator as unknown as { start: () => Promise<void> }, 'start').mockResolvedValue(undefined);
      store.createGroup({ id: 'project', name: 'Release' });
      store.setTaskGroup('project', true);
      for (const handed of bools) {
        for (const byUser of bools) {
          for (let wakes = 0; wakes <= 4; wakes++) {
            const id = `task-${handed}-${byUser}-${wakes}`;
            const to = { threadId: id, title: id };
            // Relay's own wakes in a row since the user's message, each with its reply; then, maybe, the hand-back.
            const woken = Array.from({ length: wakes }, (_, i) => [
              mkUser({ id: `${id}-wake-${i}`, taskWake: { attempt: i + 1, of: 3 } }),
              { ...reply, id: `${id}-reply-${i}` },
            ]).flat();
            store.create({
              id,
              title: id,
              createdAt: 1,
              updatedAt: 1,
              agents: [{ id: 'a', name: 'Alice', provider: 'claude', role: '' }],
              messages: [
                mkUser({ id: `${id}-user` }),
                { ...reply, id: `${id}-reply` },
                ...woken,
                ...(handed
                  ? [
                      { ...note('relay'), id: `${id}-back` },
                      { ...note(), id: `${id}-note` },
                    ]
                  : []),
              ],
              agentState: {},
              worktrees: {},
              settings: { mode: 'relay', rounds: 1, maxHops: 1, permission: 'read-only', cwd: tmpdir() },
            });
            store.moveToGroup(id, 'project');
            store.addTaskMessage(
              'project',
              byUser ? { to, text: 'Go on' } : { from: { threadId: 'w', title: 'Writer', name: 'Writer' }, to, text: 'Ready' },
            );
            const conv = store.get(id)!;
            expect(handedBack(conv.messages)).toBe(handed);
            expect(wakesInARow(conv.messages)).toBe(wakes);
            const args = [{ $: 'ToThread' }, byUser, wakes, false, false, false, false, handed, true] as const;
            const allowed = projMod.can_wake_thread!(...args);
            const capped = projMod.wake_cap_hands_back!(...args);
            const before = conv.messages.length;
            start.mockClear();
            expect(orchestrator.wakeThread(id), `${handed} ${byUser} ${wakes}`).toBe(allowed);
            expect(start).toHaveBeenCalledTimes(allowed ? 1 : 0);
            // Past the wakes in a row, Relay hands the chat back instead: one note, and no second one when asked again.
            expect(conv.messages.slice(before).map((m) => handBackOf(m))).toEqual(capped ? ['task-wakes'] : []);
            if (capped) {
              expect(orchestrator.wakeThread(id)).toBe(false);
              expect(conv.messages.length).toBe(before + 1);
            }
            expect(allowed).toBe(byUser || (!handed && wakes < 3));
            expect(capped).toBe(!byUser && !handed && wakes >= 3);
          }
        }
      }
    } finally {
      db.close();
    }
  });

  it('never queues an automation message sent with skills', async () => {
    const model = await load('automations');
    const bools = [false, true];
    for (const replying of bools)
      for (const queued of bools)
        for (const paused of bools) {
          const outcome = model.scheduled_skill_send!(replying, queued, paused) as { $: string };
          const expected = { send: 'SchedSent', busy: 'SchedBusy', skipped: 'SchedSkipped' }[scheduledSkillSend(replying, queued, paused)];
          expect(outcome.$, JSON.stringify({ replying, queued, paused })).toBe(expected);
          expect(model.is_queued!(outcome)).toBe(false);
        }
    // One that opens a new chat each time: held only while the lead member designs the team for its several skills.
    for (const skills of [0, 1, 2, 5])
      for (const designing of bools) {
        const outcome = model.new_chat_skill_send!(skills > 1, designing) as { $: string };
        expect(outcome.$, JSON.stringify({ skills, designing })).toBe(
          { send: 'SchedSent', busy: 'SchedBusy' }[newChatSkillSend(skills, designing)],
        );
        expect(model.is_queued!(outcome)).toBe(false);
      }
  });

  it('has the lead member design the team when an automation is saved with several skills it did not have, and never for one or the same set', async () => {
    const model = await load('automations');
    const set = (...names: string[]) => names.map((name) => ({ name }));
    const cases: [ReturnType<typeof set> | undefined, ReturnType<typeof set> | undefined][] = [
      [undefined, undefined],
      [undefined, set('a')],
      [set('a', 'b'), set('a')],
      [undefined, set('a', 'b')],
      [set('a'), set('a', 'b')],
      [set('a', 'b'), set('b', 'a')],
      [set('a', 'b'), set('a', 'c')],
      [set('a', 'b', 'c'), set('a', 'b')],
    ];
    for (const [before, after] of cases) {
      const several = (after?.length ?? 0) > 1;
      const adds = (after ?? []).some((u) => !before?.some((b) => b.name === u.name));
      expect(scheduleSkillsDesign(before, after), JSON.stringify({ before, after })).toBe(model.schedule_save_designs!(several, adds));
    }
  });

  it('retries tracked scheduler ticks after dispatch, including a queued or one-time run', async () => {
    const model = await load('automations');
    for (const [enabled, once] of [
      [true, false],
      [false, true],
    ] as const) {
      for (let attempt = 0; attempt <= 3; attempt++) {
        expect(model.can_retry_tracked!(false, false, attempt, true, true, false, true, enabled, once)).toBe(
          retryDelayMs(attempt + 1) !== undefined,
        );
      }
    }
    expect(model.can_retry_tracked!(false, false, 0, true, true, false, false, true, false)).toBe(false);
    expect(model.can_retry_tracked!(false, false, 0, true, true, false, true, false, false)).toBe(false);
  });

  it('checks memory, exploration, notification and publishing gates', async () => {
    const featMod = await load('features');
    expect(featMod.can_agent_touch_memory!({ $: 'MemDelete' }, false, false)).toBe(false);
    expect(featMod.can_agent_touch_memory!({ $: 'MemEdit' }, true, false)).toBe(false);
    const fallback = featMod.exploration_settings!(true, false) as { perm: { $: string }; approvals: { $: string } };
    expect(fallback.perm.$).toBe('ReadOnly');
    expect(fallback.approvals.$).toBe('Deny');
    expect((featMod.alert_transition!(false, false, true, { $: 'EndStopped' }) as { $: string }).$).toBe('AlertNone');
    for (const asking of [true, false]) {
      for (const handedBack of [true, false]) {
        // A need the first list already shows: a question, or a chat Relay handed back at one of its limits.
        const actual = alertFor(undefined, { running: false, asking, handedBack });
        const need = featMod.needs_of!(false, false, false, asking, false, handedBack) as { $: string };
        expect((featMod.alert_transition!(true, need.$ !== 'NeedNone', false, { $: 'EndNone' }) as { $: string }).$).toBe(
          actual === 'answer' || actual === 'handback' ? 'AlertNeed' : 'AlertNone',
        );
      }
    }
    expect(featMod.can_publish_app!(false, true, true)).toBe(false);
  });

  it('cross-checks a reply of a chat made since the last look, on the server’s complete lists', async () => {
    const featMod = await load('features');
    const summary = (o: Partial<ConversationSummary>): ConversationSummary => ({
      id: 'c',
      title: 'c',
      createdAt: 0,
      updatedAt: 0,
      agents: [],
      running: false,
      ...o,
    });
    const other = summary({ id: 'other', lastStatus: 'done', lastReplyId: 'o1' });
    const modelAlerts = (made: boolean, branch: boolean, hasReply: boolean, changed: boolean) =>
      (featMod.alert_transition!(false, false, featMod.reply_is_new!(made, branch, hasReply, changed), { $: 'EndDone' }) as { $: string })
        .$ === 'AlertDone';
    for (const made of [true, false])
      for (const branch of [true, false])
        for (const hasReply of [true, false])
          for (const changed of [true, false]) {
            const from = { ...(branch ? { branchFrom: { id: 'other', title: 'other' } } : {}) };
            // No reply at the end that changed: the one it had is gone (none is news).
            const start = hasReply || changed ? { lastStatus: 'done' as const, lastReplyId: 'r0' } : {};
            const end = hasReply ? { lastStatus: 'done' as const, lastReplyId: changed ? 'r1' : 'r0' } : {};
            // Its run seen going at one look (the first that sees it, when it was made since the last), over at the next.
            const t = new AlertTracker(true);
            t.next(made ? [other] : [other, summary({ ...from, ...start })]);
            expect(t.next([other, summary({ ...from, ...start, running: true })])).toEqual([]);
            const told = t.next([other, summary({ ...from, ...end })]).some((a) => a.conv.id === 'c' && a.kind === 'done');
            expect(told, `made ${made}, branch ${branch}, reply ${hasReply}, changed ${changed}`).toBe(
              modelAlerts(made, branch, hasReply, changed),
            );
            // Made and over between two looks: what it left, as the model says of a reply that did not change.
            if (made && !changed) {
              const quick = new AlertTracker(true);
              quick.next([other]);
              const now = quick.next([other, summary({ ...from, ...end })]).some((a) => a.conv.id === 'c' && a.kind === 'done');
              expect(now, `made between two looks, branch ${branch}, reply ${hasReply}`).toBe(modelAlerts(true, branch, hasReply, false));
            }
          }
  });

  it('cross-checks meeting notes lock, lease expiry, conversation scoping and voice cloud routing', async () => {
    const featMod = await load('features');

    // Single active recording lock: Bend model vs. real MeetingService
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const settings = new SettingsStore(db);
      const hub = new Hub();
      let clock = 1_000_000;
      const stubVoice = {
        prepare: () => undefined,
        transcribe: async () => 'ok',
      };
      const meetings = new MeetingService(db, stubVoice, hub, () => clock);
      const voice = new VoiceService(settings);
      const mkConv = (id: string) =>
        store.create({
          id,
          title: id,
          createdAt: 1,
          updatedAt: 1,
          agents: [],
          messages: [],
          agentState: {},
          worktrees: {},
          settings: { mode: 'relay', rounds: 1, maxHops: 5, permission: 'read-only', cwd: tmpdir() },
        });
      mkConv('m-a');
      mkConv('m-b');

      const toBendState = (s: string) =>
        s === 'prep' ? 'MeetPrep' : s === 'recording' ? 'MeetRecording' : s === 'paused' ? 'MeetPaused' : 'MeetEnded';

      // 1. Single active recording lock: Bend model vs. real MeetingService
      expect((featMod.meeting_start_gate!(false) as { $: string }).$).toBe('MeetStarted');
      meetings.start('m-a', { title: 'A' });
      expect((featMod.meeting_start_gate!(true) as { $: string }).$).toBe('MeetConflict');
      expect(() => meetings.start('m-b', { title: 'B' })).toThrow();

      // 2. Lease expiry transitions recording -> paused; paused stays paused on further lease/silence ticks
      clock += MEETING_LIMITS.leaseMs + 1000;
      meetings.checkLease();
      expect(toBendState(meetings.get('m-a')!.status)).toBe(
        (featMod.meeting_lease_tick!({ $: 'MeetRecording' }, true, false) as { $: string }).$,
      );
      expect(toBendState(meetings.get('m-a')!.status)).toBe('MeetPaused');
      // Audio ingestion while paused (in-flight flush) is allowed by both Bend and MeetingService
      expect(featMod.can_append_meeting_audio!({ $: 'MeetPaused' }, true)).toBe(true);
      expect((await meetings.ingestAudio('m-a', { stream: 'me', wav: Buffer.from('x'), startMs: 0, endMs: 500 })).segment).not.toBeNull();
      // Paused never expires on further ticks
      clock += MEETING_LIMITS.silenceStopMs + 1000;
      meetings.checkLease();
      expect(toBendState(meetings.get('m-a')!.status)).toBe(
        (featMod.meeting_lease_tick!({ $: 'MeetPaused' }, true, true) as { $: string }).$,
      );

      // 3. Silence timeout while lease is renewed ends recording in both Bend and MeetingService
      meetings.start('m-a', { title: 'A' });
      // Renew lease periodically without speech until silenceStopMs elapses
      for (let step = 0; step < Math.ceil(MEETING_LIMITS.silenceStopMs / 10_000) + 1; step++) {
        clock += 10_000;
        const m = meetings.renewLease('m-a', { speechActive: false });
        if (m.status === 'ended') break;
      }
      expect(toBendState(meetings.get('m-a')!.status)).toBe(
        (featMod.meeting_lease_tick!({ $: 'MeetRecording' }, false, true) as { $: string }).$,
      );
      expect(toBendState(meetings.get('m-a')!.status)).toBe('MeetEnded');

      // 4. Audio ingestion refused when ended, prep, or at segment limit
      expect(featMod.can_append_meeting_audio!({ $: 'MeetEnded' }, true)).toBe(false);
      await expect(meetings.ingestAudio('m-a', { stream: 'me', wav: Buffer.from('x'), startMs: 0, endMs: 500 })).rejects.toThrow();
      meetings.ensure('m-b', { title: 'B' });
      expect(featMod.can_append_meeting_audio!({ $: 'MeetPrep' }, true)).toBe(false);
      await expect(meetings.ingestAudio('m-b', { stream: 'me', wav: Buffer.from('x'), startMs: 0, endMs: 500 })).rejects.toThrow();
      expect(featMod.can_append_meeting_audio!({ $: 'MeetRecording' }, false)).toBe(false);
      expect(featMod.can_append_meeting_audio!({ $: 'MeetRecording' }, true)).toBe(true);

      // 5. Agent transcript read is strictly scoped to its own conversation
      expect(featMod.can_agent_read_meeting!(false, true)).toBe(false);
      expect(featMod.can_agent_read_meeting!(true, true)).toBe(true);
      expect(meetings.queryTranscript('m-a')).toContain('ok');
      expect(meetings.queryTranscript('m-b')).not.toContain('ok');

      meetings.shutdown();

      // Voice cloud readiness and API routing: Bend model vs. real VoiceService / resolveCloudApi
      voice.update({ mode: 'cloud', cloudBackend: 'openai', cloudModel: 'gpt-4o-mini-transcribe' });
      expect(voice.status().ready).toBe(featMod.voice_is_ready!({ $: 'VoiceCloud' }, false, false, false, true));
      settings.backends.setApiKey('openai', 'sk-test');
      expect(voice.status().ready).toBe(featMod.voice_is_ready!({ $: 'VoiceCloud' }, false, false, true, true));

      const apiCases = [
        ['auto', 'ApiAuto', 'gpt-4o-mini-transcribe', undefined, false, false],
        ['auto', 'ApiAuto', 'gemini-2.5-flash', 'https://generativelanguage.googleapis.com/v1beta/openai', true, true],
        ['auto', 'ApiAuto', 'google/gemini-2.5-flash', 'https://openrouter.ai/api/v1', true, true],
        ['transcriptions', 'ApiTranscriptions', 'gemini-2.5-flash', 'https://generativelanguage.googleapis.com/v1beta/openai', true, true],
        ['chat-audio', 'ApiChatAudio', 'whisper-1', undefined, false, false],
      ] as const;
      for (const [tsApi, bendApi, model, baseUrl, mmHost, mmModel] of apiCases) {
        const expected = resolveCloudApi(tsApi, model, baseUrl) === 'chat-audio' ? 'ResolvedChatAudio' : 'ResolvedTranscriptions';
        expect((featMod.resolve_cloud_api!({ $: bendApi }, mmHost, mmModel) as { $: string }).$).toBe(expected);
      }
    } finally {
      db.close();
    }
  });

  it('matches Generative UI pause, answer validation, and widget bridge invariants', async () => {
    const uiMod = await load('generative_ui');
    for (const [intent, tag] of [
      ['explore', 'UiExplore'],
      ['decide', 'UiDecide'],
      [undefined, 'UiUnspecified'],
    ] as const) {
      for (const hasInputs of [false, true]) {
        const spec = {
          version: 1 as const,
          ...(intent ? { intent } : {}),
          components: hasInputs
            ? [{ type: 'choice' as const, id: 'c', label: 'Pick', options: [{ value: 'a', label: 'A' }] }]
            : [{ type: 'callout' as const, tone: 'info' as const, text: 'Note' }],
        };
        expect(uiMod.ui_block_asks!({ $: tag }, hasInputs)).toBe(uiSpecAsks(spec));
      }
    }
    expect(uiMod.can_extract_generative_ui!(false, true)).toBe(false);
    expect(uiMod.can_extract_generative_ui!(true, true)).toBe(true);
    // Validate-before-submit matches validateUiAnswer
    const decideSpec = {
      version: 1 as const,
      intent: 'decide' as const,
      components: [{ type: 'choice' as const, id: 'env', label: 'Env', required: true, options: [{ value: 'prod', label: 'Prod' }] }],
    };
    for (const raw of [{ env: 'prod' }, { env: 'bad' }, {}]) {
      const valid = validateUiAnswer(decideSpec, raw).ok;
      expect(uiMod.can_submit_ui_answer!(true, false, true, false, valid)).toBe(valid);
    }
    expect(uiMod.can_submit_ui_answer!(true, true, true, false, true)).toBe(false);
    expect(uiMod.can_submit_ui_answer!(true, false, false, false, true)).toBe(false);
    expect(uiMod.can_submit_ui_answer!(true, false, true, true, true)).toBe(false);
    expect(uiMod.branch_keeps_ui_answer!(true, true, true)).toBe(false);
    expect(uiMod.branch_keeps_ui_answer!(true, false, true)).toBe(true);
    expect(uiMod.branch_keeps_ui_answer!(false, true, true)).toBe(true);
    // Widget bridge never auto-sends
    for (const [tag, payload] of [
      ['WidgetHeight', { type: 'relay-widget-height', channel: 'c1', height: 240 }],
      ['WidgetPrefill', { type: 'relay-widget-prefill', channel: 'c1', text: 'draft' }],
      ['WidgetPropose', { type: 'relay-widget-propose', channel: 'c1', summary: 'Option A' }],
    ] as const) {
      const parsed = parseWidgetBridgeMessage(payload, 'c1');
      expect(parsed).toBeDefined();
      expect(uiMod.widget_bridge_auto_sends!({ $: tag })).toBe(false);
    }
    expect(uiMod.can_serve_widget_file!(true, true, true)).toBe(true);
    expect(uiMod.can_serve_widget_file!(false, true, true)).toBe(false);
    expect(uiMod.can_serve_widget_file!(true, false, true)).toBe(false);
    expect(uiMod.can_serve_widget_file!(true, true, false)).toBe(false);
  });

  it('matches focus reading: which replies fold, what a fold hides, what needs the user, the review summary, and reading', async () => {
    const focus = await load('focus');
    const bools = [false, true];
    // Which replies fold: every combination of what decides it.
    for (let bits = 0; bits < 1 << 7; bits++) {
      const [f, live, waiting, flagged, failed, opened, more] = Array.from({ length: 7 }, (_, i) => Boolean(bits & (1 << i)));
      expect(focus.replies_fold!(f, live, waiting, flagged, failed, opened, more)).toBe(
        replyFolds({ focus: f!, live: live!, waiting: waiting!, flagged: flagged!, failed: failed!, opened: opened!, more: more! }),
      );
    }
    // Whether the team waits on a reply: stopped for it, or due once the team has replied to another card.
    for (const waitingAnswer of bools)
      for (const answerLater of bools)
        expect(focus.waits_on_user!(waitingAnswer, answerLater)).toBe(waitsOnUser({ waitingAnswer, answerLater }));
    // Where the round starts: each kind of message, in the model's terms.
    const at = (m: Partial<ChatMessage>) => ({ id: 'm', createdAt: 1, parts: [], status: 'done', ...m }) as ChatMessage;
    const messageKinds: [ChatMessage, string][] = [
      [at({ author: { kind: 'user' } }), 'MsgAsked'],
      [at({ author: { kind: 'user' }, queued: true }), 'MsgJoined'],
      [at({ author: { kind: 'user' }, queued: true, steered: ['a'] }), 'MsgJoined'],
      [at({ author: { kind: 'agent', agentId: 'a' } }), 'MsgReply'],
      [at({ author: { kind: 'system' } }), 'MsgSystem'],
    ];
    for (const [m, tag] of messageKinds) expect(focus.starts_round!({ $: tag })).toBe(startsRound(m));
    // Each kind of segment a reply has, in the model's terms: a kind added to `Segment` must be sorted here.
    const kinds: Record<Segment['kind'], string> = {
      text: 'SegText',
      activity: 'SegActivity',
      todo: 'SegTodo',
      approval: 'SegAsk',
      outbox: 'SegAsk',
      handover: 'SegAsk',
      secrets: 'SegAsk',
      command: 'SegAsk',
      'command-changed': 'SegAsk',
      steps: 'SegAsk',
      interactive: 'SegAsk',
      ui: 'SegAsk',
      schedule: 'SegAsk',
      progress: 'SegNote',
      memory: 'SegNote',
      task: 'SegNote',
      notice: 'SegNote',
      job: 'SegNote',
      'html-widget': 'SegNote',
    };
    const layerTag = { act: 'LayerAct', know: 'LayerKnow', detail: 'LayerDetail' } as const;
    for (const [kind, tag] of Object.entries(kinds) as [Segment['kind'], string][]) {
      for (const answer of bools) {
        const layer = segmentLayer(kind, answer);
        expect((focus.segment_layer!({ $: tag }, answer) as { $: string }).$).toBe(layerTag[layer]);
        expect(focus.folds_away!({ $: layerTag[layer] })).toBe(foldsAway(layer));
        for (const folds of bools) expect(focus.segment_hidden!(folds, { $: tag }, answer)).toBe(folds && foldsAway(layer));
      }
    }
    // What needs the user: an approval while a reply runs (a decision), a question the team waits on (an answer).
    const user: ChatMessage = { id: 'u', author: { kind: 'user' }, createdAt: 1, parts: [{ type: 'text', text: 'Go' }], status: 'done' };
    const asking = (pending: boolean): ChatMessage[] => [
      user,
      {
        id: 'r',
        author: { kind: 'agent', agentId: 'a' },
        agentName: 'a',
        createdAt: 2,
        status: 'streaming',
        parts: [{ type: 'approval', id: 'p', status: pending ? 'pending' : 'approved' } as unknown as ChatMessage['parts'][number]],
      },
    ];
    const question = (pending: boolean) => ({
      messages: [
        user,
        {
          id: 'q',
          author: { kind: 'agent', agentId: 'a' },
          agentName: 'a',
          createdAt: 2,
          status: 'done',
          asked: true,
          parts: [{ type: 'text', text: 'Which? [ASK_USER]' }],
        } as ChatMessage,
      ],
      pause: { askers: pending ? ['a'] : [] },
    });
    for (const running of bools) {
      for (const pending of bools) {
        const decisions = needsYou({ messages: asking(pending), running }).some((i) => i.kind === 'approval');
        expect(focus.needs_listed!({ $: 'NeedDecision' }, running, pending)).toBe(decisions);
        const answers = needsYou({ ...question(pending), running }).some((i) => i.kind === 'question');
        expect(focus.needs_listed!({ $: 'NeedAnswer' }, running, pending)).toBe(answers);
      }
    }
    // Every kind the digest lists, in the model's terms (a kind added to `NeedsItem` must be sorted here),
    // each with what waits and what no longer does: listed as the model says, running or not.
    const part = (p: Record<string, unknown>) => p as unknown as ChatMessage['parts'][number];
    const agentMsg = (id: string, parts: ChatMessage['parts'], more: Partial<ChatMessage> = {}) =>
      ({ id, author: { kind: 'agent', agentId: 'a' }, agentName: 'a', createdAt: 2, status: 'done', parts, ...more }) as ChatMessage;
    const system = (id: string, more: Record<string, unknown>) =>
      ({ id, author: { kind: 'system' }, createdAt: 3, parts: [], status: 'done', ...more }) as unknown as ChatMessage;
    const scenarios: Record<
      NeedsItem['kind'],
      { tag: string; make: (pending: boolean) => { messages: ChatMessage[]; pause?: { askers: string[] } } }
    > = {
      approval: { tag: 'NeedDecision', make: (p) => ({ messages: asking(p) }) },
      handover: {
        tag: 'NeedDecision',
        make: (p) => ({
          messages: [user, agentMsg('h', [part({ type: 'handover', id: 'h1', status: p ? 'pending' : 'done' })], { status: 'streaming' })],
        }),
      },
      outbox: {
        tag: 'NeedDecision',
        make: (p) => ({ messages: [user, agentMsg('o', [part({ type: 'outbox', id: 'o1', status: p ? 'pending' : 'sent' })])] }),
      },
      question: { tag: 'NeedAnswer', make: (p) => question(p) },
      steps: {
        tag: 'NeedAnswer',
        make: (p) => ({
          messages: [user, agentMsg('s', [part({ type: 'steps', id: 's1', steps: [{ text: 'Do it' }] })], { asked: true })],
          pause: { askers: p ? ['a'] : [] },
        }),
      },
      design: {
        tag: 'NeedAnswer',
        make: (p) => ({ messages: [user, system('d', { plan: { status: 'ready', awaitingConfirmation: p } })] }),
      },
      checks: {
        tag: 'NeedAnswer',
        make: (p) => ({
          messages: [user, system('c', { checks: { status: p ? 'failed' : 'passed', outcomes: [{ status: p ? 'failed' : 'passed' }] } })],
        }),
      },
      failed: {
        tag: 'NeedAnswer',
        make: (p) => ({ messages: [user, agentMsg('f', [part({ type: 'text', text: 'x' })], { status: p ? 'error' : 'done' })] }),
      },
      ...Object.fromEntries(
        (['risk', 'decision', 'conflict', 'verify'] as const).map((kind) => [
          kind,
          {
            tag: 'NeedAnswer',
            make: (p: boolean) => ({
              messages: [
                user,
                system('v', {
                  review: {
                    status: 'ready',
                    lead: { provider: 'claude' },
                    summary: 'S.',
                    highlights: [{ kind: p ? kind : 'note', note: 'N' }],
                  },
                }),
              ],
            }),
          },
        ]),
      ),
    } as Record<NeedsItem['kind'], { tag: string; make: (pending: boolean) => { messages: ChatMessage[]; pause?: { askers: string[] } } }>;
    for (const [kind, { tag, make }] of Object.entries(scenarios))
      for (const running of bools)
        for (const pending of bools)
          expect([kind, running, pending, needsYou({ ...make(pending), running }).some((i) => i.kind === kind)]).toEqual([
            kind,
            running,
            pending,
            focus.needs_listed!({ $: tag }, running, pending),
          ]);
    // The review summary: the lead agent's finished review with a summary, never the last reply.
    for (const ready of bools) {
      for (const summary of bools) {
        const review = {
          id: 'v',
          author: { kind: 'system' },
          createdAt: 3,
          parts: [],
          status: 'done',
          review: { status: ready ? 'ready' : 'reviewing', lead: { provider: 'claude' }, ...(summary ? { summary: 'B.' } : {}) },
        } as unknown as ChatMessage;
        const last = {
          id: 'r',
          author: { kind: 'agent', agentId: 'a' },
          createdAt: 2,
          status: 'done',
          parts: [{ type: 'text', text: 'A.' }],
        };
        const digest = roundDigest([user, last as ChatMessage, review]);
        expect(focus.digest_has_review_summary!(ready, summary)).toBe(digest.review !== undefined);
      }
    }
    // Reading: in front, at the end of the list, and only forward.
    for (const visible of bools)
      for (const atEnd of bools)
        for (const newer of bools) expect(focus.records_read!(visible, atEnd, newer)).toBe(recordsRead({ visible, atEnd, newer }));
    // The end of the list for reading: its bottom, or the digest where it stopped for the latest review.
    for (const atBottom of bools)
      for (const landedOnLast of bools)
        for (const atLanding of bools) {
          const p = {
            distance: atBottom ? 0 : 300,
            slack: 8,
            scrollTop: 884,
            lastId: 'v1',
            landedId: landedOnLast ? 'v1' : 'v0',
            landing: atLanding ? 884 : 934,
          };
          expect(focus.at_reading_end!(atBottom, landedOnLast, atLanding)).toBe(atReadingEnd(p));
        }
  });

  it('matches Labs CodeAct/RLM and Decision model fail-closed invariants', async () => {
    const featMod = await load('features');

    // 1. Labs tool mode (CodeAct / RLM): native Windows & sandbox guard, always-sandboxed run_code, RLM source validation
    expect(featMod.can_run_lab_tools!({ $: 'LabOff' }, false, true, true)).toBe(false);
    expect(featMod.can_run_lab_tools!({ $: 'LabCodeAct' }, true, true, true)).toBe(false);
    expect(featMod.can_run_lab_tools!({ $: 'LabRlm' }, false, false, true)).toBe(false);
    expect(featMod.can_run_lab_tools!({ $: 'LabRlm' }, false, true, true)).toBe(true);
    for (const permTag of ['ReadOnly', 'Edit', 'Full'] as const) {
      expect(featMod.run_code_uses_sandbox!({ $: permTag })).toBe(true);
    }
    expect(featMod.can_use_rlm_source!({ $: 'RlmConnection' }, true)).toBe(true);
    expect(featMod.can_use_rlm_source!({ $: 'RlmToollessCli' }, true)).toBe(true);
    expect(featMod.can_use_rlm_source!({ $: 'RlmOtherCli' }, true)).toBe(false);
    // Real validLabs accepts claude/copilot/muse for RLM CLI source and rejects codex/grok/cursor
    expect(() => validLabs({ mode: 'rlm', rlmModel: 'cli:claude/default' }, [], (p) => p === 'claude')).not.toThrow();
    expect(() => validLabs({ mode: 'rlm', rlmModel: 'cli:codex/default' }, [], () => true)).toThrow();

    // 2. Labs decision model: fail-closed gate, Approve-for-me outsideSandbox, Lead Review, round 1, hardware default
    expect(featMod.can_use_decision_gate!({ $: 'DecOff' }, true, true, false, true, false, true)).toBe(false);
    expect(featMod.can_use_decision_gate!({ $: 'DecSystemOne' }, true, true, true, true, false, true)).toBe(false);
    expect(featMod.can_use_decision_gate!({ $: 'DecSystemOne' }, true, true, false, true, true, true)).toBe(false);
    expect(featMod.can_use_decision_gate!({ $: 'DecSystemOne' }, true, true, false, true, false, false)).toBe(false);
    expect(featMod.can_use_decision_gate!({ $: 'DecSystemOne' }, true, true, false, true, false, true)).toBe(true);

    const alwaysYesDeps: DecisionDeps = {
      send: async () =>
        new Response(
          JSON.stringify({
            answers: {
              action: { choice: 'approve', confidence: 0.99, abstain: false },
              safe: { value: true, confidence: 0.99, abstain: false },
              needs_review: { value: false, confidence: 0.99, abstain: false },
              discussion: { choice: 'converged', confidence: 0.99, abstain: false },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      net: { lookup: async () => ['127.0.0.1'] },
      relayPorts: () => [8787],
      own: () => ['127.0.0.1'],
    };
    const decCfg = { backend: 'systemone' as const, url: 'http://127.0.0.1:8000', minConfidence: 0.85 };

    // Approve-for-me: outsideSandbox ALWAYS escalates, matching Bend
    for (const outsideSandbox of [false, true]) {
      const tsVerdict = await decideApproval(
        decCfg,
        {
          request: { kind: 'command', command: 'npm test', detail: 'npm test', outsideSandbox },
          messages: [],
          agent: { name: 'Claude', provider: 'claude' },
          permission: 'edit',
          cwds: ['/repo'],
        },
        undefined,
        alwaysYesDeps,
      );
      expect(Boolean(tsVerdict?.approve)).toBe(featMod.decision_can_auto_approve!(true, outsideSandbox, true, true));
    }

    // Lead review: changed files or failed checks NEVER skip, matching Bend
    for (const hasChangedFiles of [false, true]) {
      for (const hasFailedChecks of [false, true]) {
        const tsVerdict = await decideLeadReviewNeeded(
          decCfg,
          {
            replies: [{ author: 'Claude', text: 'Done', changedFiles: hasChangedFiles ? ['a.ts'] : [] }],
            hasFailedChecks,
          },
          undefined,
          alwaysYesDeps,
        );
        expect(tsVerdict === 'skip').toBe(featMod.decision_can_skip_lead_review!(true, hasChangedFiles, hasFailedChecks, true));
      }
    }

    // Multi-agent round convergence: round 1 NEVER stops early, matching Bend
    for (const round of [1, 2]) {
      const tsVerdict = await decideRoundContinue(
        decCfg,
        {
          question: 'Explain closures',
          round,
          rounds: 3,
          agents: [{ name: 'A', role: 'dev' }],
          lastRoundReplies: [{ name: 'A', text: 'Done' }],
        },
        undefined,
        alwaysYesDeps,
      );
      expect(tsVerdict === 'stop').toBe(featMod.decision_can_stop_round!(true, round === 1, true));
    }

    // Hardware auto-detected default preset matches Bend
    for (const hasGpu of [true, false]) {
      const bendTag = (featMod.recommended_decision_preset!(hasGpu) as { $: string }).$;
      expect(recommendedDecisionPreset(hasGpu)).toBe(bendTag === 'PresetWinnowE4b' ? 'winnow-e4b' : 'laya-auto');
    }
  });

  // --- Context workspace (`bend/context_workspace.bend`) ------------------------------------------------------------

  const CTX_PERMS: Permission[] = ['read-only', 'edit', 'full'];
  const permOf = (p: Permission) => ({ $: p === 'read-only' ? 'ReadOnly' : p === 'edit' ? 'Edit' : 'Full' });
  const ctxChat = (id: string, permission: Permission, cwd: string, approvals?: 'deny'): Conversation => ({
    id,
    title: id,
    createdAt: 1,
    updatedAt: 1,
    agents: [{ id: 'a', name: 'Alice', provider: 'claude', role: '' }],
    settings: { mode: 'roundtable', rounds: 1, maxHops: 2, permission, cwd, ...(approvals ? { approvals } : {}) },
    messages: [],
    agentState: {},
    worktrees: {},
  });
  /** A stand-in for Harness Relay's tools: what each turn is granted, and with what. */
  const ctxGateway = (onGrant: (ctx: GatewayContext, groups: readonly GatewayGroup[]) => void) =>
    ({
      grant(ctx: GatewayContext, groups: readonly GatewayGroup[]) {
        onGrant(ctx, groups);
        return {
          spec: { name: 'relay', transport: 'stdio' as const, command: 'node', args: ['relay-mcp.mjs'], url: '', env: {}, headers: {} },
          revoke: () => undefined,
        };
      },
      toolNames: () => [...CONTEXT_TOOL_NAMES],
      tool: () => undefined,
      hookProgram: () => undefined,
    }) as unknown as ToolGateway;
  /** Harness Relay's sandbox as a stand-in: on which system, whether it starts, and the spec of each run it is given. */
  const ctxRunDeps = (
    runRoot: string,
    o: { platform?: NodeJS.Platform; ok?: boolean; specs?: RelaySandboxSpec[] } = {},
  ): ContextRunDeps => ({
    platform: o.platform ?? 'linux',
    env: {},
    protectedPaths: () => [],
    privateRoots: () => [],
    available: () => (o.ok === false ? { ok: false, reason: 'no bwrap' } : { ok: true }),
    makeRunDirs: () => ({ root: runRoot, tmp: join(runRoot, 'tmp'), hostTmp: join(runRoot, 'host') }),
    removeRunDirs: () => undefined,
    sandboxCommand: (async (bin: string, args: string[], env: NodeJS.ProcessEnv, spec: RelaySandboxSpec) => {
      o.specs?.push(spec);
      return { bin, args, env, dispose: async () => undefined };
    }) as unknown as ContextRunDeps['sandboxCommand'],
    runProcess: async () => ({
      code: 0,
      signal: null,
      stdout: 'ok',
      stderr: '',
      stdoutBytes: Buffer.from('ok'),
      stdoutTruncated: false,
      stdoutSize: 2,
      timedOut: false,
      aborted: false,
    }),
  });
  const ctxTool = (tools: GatewayTool[], name: string) => tools.find((t) => t.name === name)!;
  const gatewayCtx = (convId: string, cwd: string, permission: Permission, more: Partial<GatewayContext> = {}): GatewayContext => ({
    convId,
    agentId: 'a',
    agentName: 'Alice',
    messageId: 'm',
    cwd,
    permission,
    unattended: false,
    signal: new AbortController().signal,
    ...more,
  });
  /** One real turn of the conversation, its member a stand-in Claude Code that does `inTurn`; what failed there is thrown. */
  const ctxTurn = async (orchestrator: Orchestrator, convId: string, inTurn: () => Promise<void> = async () => {}) => {
    const was = runners.claude;
    let failure: unknown;
    runners.claude = {
      provider: 'claude',
      async run(o) {
        try {
          await inTurn();
        } catch (err) {
          failure = err;
        }
        o.onEvent({ type: 'text', text: 'ok' });
        return { sessionId: 's' };
      },
    } as typeof runners.claude;
    try {
      await orchestrator.send(convId, 'hello');
      await vi.waitFor(() => expect(orchestrator.isRunning(convId)).toBe(false), { interval: 5 });
    } finally {
      runners.claude = was;
    }
    if (failure) throw failure;
  };

  it(
    'cross-checks context_run: granted in real turns as Bend says, refused in read-only, else run only in a read-only sandbox that reaches no host',
    { timeout: slow(60_000) },
    async () => {
      const model = await load('context_workspace');
      const permMod = await load('permissions');
      const db = openDatabase(':memory:');
      const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'relay-bend-ctx-run-')));
      const repos = realpathSync(mkdtempSync(join(tmpdir(), 'relay-bend-ctx-repos-')));
      // The turns' snapshots in a folder of the test's own, never the data folder's `repos`.
      setRepoStore(repos);
      try {
        const store = new Store(db);
        const settings = new SettingsStore(db);
        // Its grant, in real turns: each permission, native Windows or not, the sandbox's last answer (none yet, its
        // probe still running; yes; no), and the tool library's row on (off where all the rest would grant it).
        let n = 0;
        for (const windows of [false, true])
          for (const answer of ['none', 'yes', 'no'] as const) {
            const orchestrator = new Orchestrator(store, new Hub(), settings);
            let granted: readonly GatewayGroup[] | undefined;
            orchestrator.outbox = new Outbox(db);
            orchestrator.gateway = ctxGateway((_ctx, groups) => (granted = groups));
            orchestrator.checkCommandDeps = { ...orchestrator.checkCommandDeps, platform: windows ? 'win32' : 'linux' };
            orchestrator.contextSandboxCheck =
              answer === 'none'
                ? () => new Promise(() => {})
                : async () => (answer === 'yes' ? { ok: true } : { ok: false, reason: 'no bwrap' });
            if (answer !== 'none') await orchestrator.contextRunStatus();
            for (const on of !windows && answer === 'yes' ? [false, true] : [true])
              for (const p of CTX_PERMS) {
                settings.setContextWorkspace(on);
                const conv = ctxChat(`ctx-grant-${n++}`, p, cwd);
                store.create(conv);
                granted = undefined;
                await ctxTurn(orchestrator, conv.id);
                // (Set in the turn: TypeScript cannot see it.)
                const groups = granted as readonly GatewayGroup[] | undefined;
                const label = JSON.stringify({ windows, answer, on, p });
                expect(groups?.includes('context') ?? false, label).toBe(on);
                expect(groups?.includes('contextRun') ?? false, label).toBe(
                  model.context_run_granted!(on, permOf(p), windows, answer === 'no'),
                );
              }
          }

        // A call, at each permission, on each system, with the sandbox starting or not: the conversation's place given.
        const cw = new ContextWorkspaceStore(db);
        const conv = ctxChat('ctx-run', 'edit', cwd);
        store.create(conv);
        writeFileSync(join(cwd, 'notes.md'), '# Notes\nhello');
        const place = { protectedPaths: [join(cwd, 'kept')], privateRoots: [join(cwd, 'private')] };
        for (const p of CTX_PERMS)
          for (const windows of [false, true])
            for (const ok of [false, true]) {
              const specs: RelaySandboxSpec[] = [];
              const tools = contextTools({
                store: cw,
                enabled: () => true,
                runDeps: ctxRunDeps(join(cwd, 'run'), { platform: windows ? 'win32' : 'linux', ok, specs }),
              });
              const ctx = gatewayCtx(conv.id, cwd, p, { contextPlace: async () => place });
              const label = JSON.stringify({ p, windows, ok });
              const res = await ctxTool(tools, 'context_run').run!({ command: 'git log --oneline' }, ctx);
              const outcome = (model.context_run_outcome!(permOf(p), windows, ok) as { $: string }).$;
              // Never outside the sandbox: what it does not run there, it refuses.
              expect(specs.length === 1 && !res.isError ? 'CtxRunSandboxed' : 'CtxRunRefused', label).toBe(outcome);
              expect(Boolean(res.isError), label).toBe(outcome === 'CtxRunRefused');
              for (const spec of specs) {
                const sandboxPerm = model.context_sandbox_perm!(permOf(p)) as { $: string };
                expect(permOf(spec.permission).$, label).toBe(sandboxPerm.$);
                expect(permMod.sandbox_required!(sandboxPerm, false)).toBe(true);
                // No host without asking, none asked about, no local port.
                expect(spec.allowedHosts.length > 0 || spec.requestApproval !== undefined || Boolean(spec.localPorts?.length), label).toBe(
                  model.context_sandbox_hosts!(permOf(p)),
                );
                const cwds = [spec.cwd, ...(spec.extraCwds ?? [])];
                expect(
                  spec.permission !== 'read-only' || spec.writable.some((w) => cwds.some((c) => isWithin(w, c) || isWithin(c, w))),
                  label,
                ).toBe(model.context_sandbox_writes_cwd!(permOf(p)));
                expect(spec.protectedPaths, label).toEqual(place.protectedPaths);
                expect(spec.privateRoots, label).toEqual(place.privateRoots);
              }
              // `context_index`'s read of a file it checked: inside the sandbox below full access, as `context_run` runs;
              // refused there where the sandbox does not run (native Windows, or where it does not start); by the server
              // with full access only.
              specs.length = 0;
              const indexed = await ctxTool(tools, 'context_index').run!({ path: 'notes.md' }, ctx);
              expect(!indexed.isError, label).toBe(model.context_index_reads_file!(permOf(p), windows, ok));
              expect(specs.length > 0, label).toBe(model.context_index_reads_in_sandbox!(permOf(p), windows, ok));
              expect(!indexed.isError && specs.length === 0, label).toBe(model.context_index_server_opens!(permOf(p), windows, ok));
              for (const spec of specs) {
                expect(spec.permission, label).toBe('read-only');
                expect(spec.allowedHosts, label).toEqual([]);
                expect(spec.protectedPaths, label).toEqual(place.protectedPaths);
              }
            }
      } finally {
        db.close();
        setRepoStore();
        rmSync(cwd, { recursive: true, force: true });
        rmSync(repos, { recursive: true, force: true });
      }
    },
  );

  // On native Windows no sandbox takes the paths a run may not read: a member's run is told none (`protectedReads()`).
  it.skipIf(process.platform === 'win32')(
    'cross-checks what Context workspace may not read against what a member’s own run may not, in a project chat, at every permission',
    { timeout: slow(60_000) },
    async () => {
      const model = await load('context_workspace');
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-bend-ctx-project-')));
      // The server's modules again, with a data folder of the test's own: Harness Relay's folders are made there.
      const dataDir = join(root, 'data');
      vi.resetModules();
      process.env.RELAY_DATA_DIR = dataDir;
      const db0 = await import('../src/server/db');
      const { Orchestrator: Orch } = await import('../src/server/orchestrator');
      const { Store: Store0 } = await import('../src/server/store');
      const { SettingsStore: Settings0, DATA_DIR: data } = await import('../src/server/settings');
      const { Hub: Hub0 } = await import('../src/server/hub');
      const protect = await import('../src/server/protect');
      const sandbox = await import('../src/server/relaySandbox');
      const { privateRoots: privateRoots0 } = await import('../src/server/agents/open');
      const { readIndexableFile: readIndexable } = await import('../src/server/contextWorkspace');
      delete process.env.RELAY_DATA_DIR;
      expect(data).toBe(dataDir);
      const db = db0.openDatabase(':memory:');
      try {
        const store = new Store0(db);
        const settings = new Settings0(db);
        const orchestrator = new Orch(store, new Hub0(), settings);
        const inner = orchestrator as unknown as {
          contextPlace(conv: Conversation): Promise<{ protectedPaths: string[]; privateRoots: string[] }>;
          projectDenials(conv: Conversation, literal: boolean): Promise<{ paths: string[] }>;
        };
        const project = join(root, 'project');
        mkdirSync(join(project, '.git'), { recursive: true });
        writeFileSync(join(project, '.git', 'HEAD'), 'ref: refs/heads/main\n');
        writeFileSync(join(project, '.env'), 'TOKEN=x\n');
        mkdirSync(join(project, 'src'));
        writeFileSync(join(project, 'src', 'app.ts'), 'export {};\n');
        store.createGroup({ id: 'ctx-game', name: 'Game' });
        store.setTaskGroup('ctx-game', true, 'Ship it');
        store.setTaskRoot('ctx-game', project);
        // Its own folder: a worktree of its own, as parallel mode gives it, in `data/worktrees` (a private root);
        // Harness Relay's own files (another project's inputs), a run folder of its sandbox, another chat's worktree.
        const own = join(data, 'worktrees', 'ctx-project', 'a');
        const other = join(data, 'worktrees', 'ctx-other');
        const inputs = join(protect.projectInputsRoot(), 'ctx-elsewhere');
        const runs = join(sandbox.relaySandboxRoot(), 'ctx-run');
        for (const dir of [own, other, inputs, runs]) mkdirSync(dir, { recursive: true });
        store.create(ctxChat('ctx-project', 'edit', own));
        store.moveToGroup('ctx-project', 'ctx-game');
        const files: [string, Record<string, unknown>, string][] = [
          ['Harness Relay’s own files', { $: 'RelayOwnPath' }, join(inputs, 'brief.md')],
          ['a run folder of the relay sandbox', { $: 'RunFolderPath' }, join(runs, 'secrets.env')],
          ['another chat’s worktree', { $: 'OtherWorktreePath' }, join(other, 'notes.md')],
          ['the project’s git folder', { $: 'ProjectGitPath' }, join(project, '.git', 'HEAD')],
          [
            'the project’s secret file',
            { $: 'ProjectFilePath', reach: { $: 'ReadFolder' }, matches: true, covered: false },
            join(project, '.env'),
          ],
          [
            'a plain file of the project',
            { $: 'ProjectFilePath', reach: { $: 'ReadFolder' }, matches: false, covered: false },
            join(project, 'src', 'app.ts'),
          ],
          ['its own folder', { $: 'OwnPath' }, join(own, 'own.md')],
        ];
        for (const [, , file] of files) if (!existsSync(file)) writeFileSync(file, 'text\n');
        const within = (file: string, dirs: readonly string[]) => dirs.some((d) => isWithin(file, d));
        let first: { protectedPaths: string[]; privateRoots: string[] } | undefined;
        for (const p of CTX_PERMS) {
          const conv = store.get('ctx-project')!;
          conv.settings.permission = p;
          const place = await inner.contextPlace(conv);
          // The same place whatever the chat's permission.
          expect(place).toEqual((first ??= place));
          // What a member's own run is told it may not read (orchestrator.ts's turn, a project with no inputs of its
          // own), below full access: Claude Code's (and the other CLIs not in Harness Relay's own sandbox)
          // `agentProtectedReads()` and `projectDenials()`; an open agent's `protectedReads()`, `projectDenials()` by
          // name, and its sandbox's private roots. At full access, nothing.
          const claudeKept = p === 'full' ? [] : [...protect.agentProtectedReads(), ...(await inner.projectDenials(conv, false)).paths];
          const openKept = p === 'full' ? [] : [...protect.protectedReads(), ...(await inner.projectDenials(conv, true)).paths];
          const openPrivate = p === 'full' ? [] : privateRoots0(settings.openAgentHome('opencode'), undefined, settings.openAgentRoots());
          for (const [label, tag, file] of files) {
            const what = `${label} (${p})`;
            const turnKeeps = model.turn_keeps!(permOf(p), tag) as boolean;
            const contextKeeps = model.context_keeps!(tag) as boolean;
            expect(within(file, claudeKept), what).toBe(turnKeeps);
            expect(within(file, openKept) || (within(file, openPrivate) && !within(file, [own])), what).toBe(turnKeeps);
            expect(within(file, place.protectedPaths) || (within(file, place.privateRoots) && !within(file, [own])), what).toBe(
              contextKeeps,
            );
            // `context_index` reads it only where the place does not keep it, its turn's own folders being `own`.
            let read = true;
            try {
              readIndexable(file, [own, project, data], {
                protectedPaths: place.protectedPaths,
                privateRoots: place.privateRoots,
                withheld: new Set(),
              });
            } catch {
              read = false;
            }
            expect(read, what).toBe(!contextKeeps);
          }
        }
      } finally {
        db.close();
        vi.resetModules();
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it(
    'cross-checks context_fetch’s reach against Bend: every permission, the orchestrator’s own answers, redirects, and nearby addresses',
    { timeout: slow(60_000) },
    async () => {
      const model = await load('context_workspace');
      const db = openDatabase(':memory:');
      const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'relay-bend-ctx-fetch-')));
      const repos = realpathSync(mkdtempSync(join(tmpdir(), 'relay-bend-ctx-repos-')));
      setRepoStore(repos);
      try {
        const store = new Store(db);
        const settings = new SettingsStore(db);
        settings.setContextWorkspace(true);
        const hub = new Hub();
        const orchestrator = new Orchestrator(store, hub, settings);
        orchestrator.outbox = new Outbox(db);
        let granted: GatewayContext | undefined;
        orchestrator.gateway = ctxGateway((ctx) => (granted = ctx));
        orchestrator.contextSandboxCheck = async () => ({ ok: false, reason: 'not needed here' });
        // A host's answers are in its name: `a1` always allowed (the conversation's allow rule), `u1` allowed by the user.
        const verdicts = [false, true].flatMap((always) => [false, true].map((user) => ({ always, user })));
        const hostOf = (v: { always: boolean; user: boolean }, n: string) => `a${+v.always}u${+v.user}-${n}.example`;
        const verdictOf = (v: { always: boolean; user: boolean }) => ({
          $: 'HostVerdict',
          always: v.always,
          lead_approved: false,
          user_allows: v.user,
        });
        const allowRules = ['first', 'second'].flatMap((n) =>
          verdicts.filter((v) => v.always).map((v) => ({ kind: 'fetch' as const, key: hostOf(v, n) })),
        );
        // The hosts the stand-in network was sent a request: those reached.
        let sent: string[] = [];
        let nearby = false;
        const net = {
          lookup: async () => [nearby ? '127.0.0.1' : '93.184.216.34'],
          send: async (url: URL) => {
            sent.push(url.hostname);
            const to = url.searchParams.get('to');
            return to
              ? new Response(null, { status: 302, headers: { location: to } })
              : new Response('hello', { status: 200, headers: { 'content-type': 'text/plain' } });
          },
        } as unknown as McpNet;
        const tools = contextTools({
          store: new ContextWorkspaceStore(db),
          enabled: () => true,
          runDeps: ctxRunDeps(join(cwd, 'run')),
          net,
        });
        const fetchTool = ctxTool(tools, 'context_fetch');
        // The user, answering each question the chat shows as the host's name says.
        const answered = new Set<string>();
        const answering = (convId: string) =>
          hub.subscribe(convId, (e) => {
            if (e.type !== 'message') return;
            for (const part of e.message.parts) {
              if (part.type !== 'approval' || part.status !== 'pending' || answered.has(part.id)) continue;
              answered.add(part.id);
              const allow = /^a\du1-/.test(new URL(part.detail ?? '').hostname);
              queueMicrotask(() => orchestrator.answerApproval(convId, part.id, { allow }));
            }
          });
        let n = 0;
        for (const p of CTX_PERMS)
          for (const asks of [true, false]) {
            const conv = { ...ctxChat(`ctx-fetch-${n++}`, p, cwd, asks ? undefined : 'deny'), allowRules };
            store.create(conv);
            const stop = answering(conv.id);
            try {
              await ctxTurn(orchestrator, conv.id, async () => {
                const ctx = granted!;
                // A conversation whose approvals are `deny` has no way to ask.
                expect(ctx.ask === undefined).toBe(!asks);
                const asked: string[] = [];
                const counting: GatewayContext = {
                  ...ctx,
                  ...(ctx.ask ? { ask: (req) => (asked.push(new URL(req.detail ?? '').hostname), ctx.ask!(req)) } : {}),
                };
                // A run nobody watches (an automation's): its approvals refused unless always allowed (`refuseApprovals`).
                const run = (orchestrator as unknown as { runs: Map<string, { refuseApprovals?: boolean }> }).runs.get(conv.id)!;
                for (const unattended of asks ? [false, true] : [false]) {
                  run.refuseApprovals = unattended;
                  const ask = { $: !asks ? 'AskNobody' : unattended ? 'AskUnattended' : 'AskAttended' };
                  for (const one of verdicts)
                    for (const two of [undefined, ...verdicts]) {
                      // A redirect to the same host (`two` undefined), or to another.
                      const h1 = hostOf(one, 'first');
                      const h2 = two ? hostOf(two, 'second') : h1;
                      const label = JSON.stringify({ p, asks, unattended, one, two });
                      sent = [];
                      asked.length = 0;
                      const res = await fetchTool.run!(
                        { url: `https://${h1}/start?to=${encodeURIComponent(`https://${h2}/next`)}` },
                        counting,
                      );
                      const reach = (
                        model.context_fetch_reach!(permOf(p), ask, verdictOf(one), verdictOf(two ?? one), !two) as { $: string }
                      ).$;
                      expect(sent, label).toEqual(reach === 'ReachNone' ? [] : reach === 'ReachFirst' ? [h1] : [h1, h2]);
                      expect(Boolean(res.isError), label).toBe(reach !== 'ReachBoth');
                      // Asked about each new host before it is reached, never twice in one fetch, never at full access.
                      expect(asked, label).toEqual(p === 'full' || !asks ? [] : reach === 'ReachNone' || !two ? [h1] : [h1, h2]);
                    }
                  // Whatever the answers and the permission: http(s) only, no credentials in the URL, no address nearby.
                  for (const v of verdicts)
                    for (const http of [false, true])
                      for (const creds of [false, true])
                        for (const near of [false, true]) {
                          sent = [];
                          nearby = near;
                          const url = `${http ? 'https' : 'ftp'}://${creds ? 'user:pw@' : ''}${hostOf(v, 'first')}/page`;
                          await fetchTool.run!({ url }, counting);
                          nearby = false;
                          expect(sent.length > 0, JSON.stringify({ p, asks, unattended, v, http, creds, near })).toBe(
                            model.context_fetch_hop_sent!(permOf(p), ask, verdictOf(v), http, creds, near),
                          );
                        }
                }
                run.refuseApprovals = false;
              });
            } finally {
              stop();
            }
          }
      } finally {
        db.close();
        setRepoStore();
        rmSync(cwd, { recursive: true, force: true });
        rmSync(repos, { recursive: true, force: true });
      }
    },
  );

  // Files no one may read, FIFOs and hard links: POSIX only.
  it.skipIf(process.platform === 'win32')(
    'cross-checks context_index’s file reads against Bend: what it refuses, and that it opens none it refuses for what it checks first',
    { timeout: slow(30_000) },
    async () => {
      const model = await load('context_workspace');
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-bend-ctx-index-')));
      const outside = realpathSync(mkdtempSync(join(tmpdir(), 'relay-bend-ctx-out-')));
      // Whether a file was opened: one no one may read fails at its open ("Could not open"), never at a check made
      // before it. Root reads it anyway: there only what is refused is compared.
      const unreadable = process.getuid?.() !== 0;
      try {
        mkdirSync(join(root, '.git'));
        writeFileSync(join(root, '.git', 'config'), 'x');
        mkdirSync(join(root, 'sub', '.GIT'), { recursive: true });
        writeFileSync(join(root, 'sub', '.GIT', 'HEAD'), 'x');
        mkdirSync(join(root, 'kept'));
        writeFileSync(join(root, 'kept', 'a.txt'), 'x');
        mkdirSync(join(root, 'private', 'other'), { recursive: true });
        writeFileSync(join(root, 'private', 'other', 'b.txt'), 'x');
        mkdirSync(join(root, 'dir'));
        for (const f of ['ok.txt', 'held.txt', 'linked.txt']) writeFileSync(join(root, f), 'hello world');
        linkSync(join(root, 'linked.txt'), join(root, 'linked-too.txt'));
        for (const f of ['big.txt', 'held-big.txt']) writeFileSync(join(root, f), 'x'.repeat(64));
        writeFileSync(join(root, 'bin.dat'), Buffer.from([0x68, 0x00, 0x69]));
        writeFileSync(join(outside, 'escape.txt'), 'x');
        let fifo = true;
        try {
          execFileSync('mkfifo', [join(root, 'pipe')]);
        } catch {
          fifo = false;
        }
        const key = (f: string) => fileKey(statSync(join(root, f), { bigint: true }));
        const opts = {
          protectedPaths: [join(root, 'kept')],
          privateRoots: [join(root, 'private')],
          withheld: new Set([key('held.txt'), key('held-big.txt')]),
          maxBytes: 32,
        };
        // Each path asked for, and its flags in the model: NUL, inside a root, `.git`, kept, regular, withheld, several
        // links, within the size limit, binary.
        type Flags = [boolean, boolean, boolean, boolean, boolean, boolean, boolean, boolean, boolean];
        const plain: Flags = [false, true, false, false, true, false, false, true, false];
        const flag = (i: number, v: boolean) => plain.map((x, j) => (j === i ? v : x)) as Flags;
        const cases: [string, Flags][] = [
          ['ok.txt', plain],
          ['ok.txt\0.md', flag(0, true)],
          [join(outside, 'escape.txt'), flag(1, false)],
          ['.git/config', flag(2, true)],
          ['sub/.GIT/HEAD', flag(2, true)],
          ['kept/a.txt', flag(3, true)],
          ['private/other/b.txt', flag(3, true)],
          ['dir', flag(4, false)],
          ...(fifo ? [['pipe', flag(4, false)] as [string, Flags]] : []),
          ['held.txt', flag(5, true)],
          ['linked.txt', flag(6, true)],
          ['big.txt', flag(7, false)],
          ['bin.dat', flag(8, true)],
          ['held-big.txt', [false, true, false, false, true, true, false, false, false]],
        ];
        const refusal = (rel: string) => {
          try {
            readIndexableFile(rel, [root], opts);
            return undefined;
          } catch (err) {
            return (err as Error).message;
          }
        };
        /** The refusal when the file itself may not be read. */
        const refusalUnreadable = (rel: string) => {
          const file = isAbsolute(rel) ? rel : join(root, rel.split('\0')[0]!);
          const mode = statSync(file).mode & 0o777;
          chmodSync(file, 0o000);
          try {
            return refusal(rel);
          } finally {
            chmodSync(file, mode);
          }
        };
        // The observable itself: a file that passes every check fails at its open when no one may read it.
        if (unreadable) expect(refusalUnreadable('ok.txt')).toMatch(/Could not open file/);
        for (const [rel, flags] of cases) {
          const label = JSON.stringify({ rel, flags });
          const expected = (model.context_index_outcome!(...flags) as { $: string }).$;
          const refused = refusal(rel);
          if (refused === undefined) {
            expect('IndexRead', label).toBe(expected);
            continue;
          }
          expect(expected, label).not.toBe('IndexRead');
          if (!unreadable) continue;
          const opened = /Could not open file/.test(refusalUnreadable(rel) ?? '');
          expect(opened ? 'IndexRefusedOpened' : 'IndexRefusedUnopened', label).toBe(expected);
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
        rmSync(outside, { recursive: true, force: true });
      }
    },
  );

  it(
    'cross-checks steering and capture against Bend: only page dumps context_fetch could read refused, where each CLI asks before a call, the calls each CLI’s hooks are asked about, the outputs replaced, the notes after a long output',
    { timeout: slow(60_000) },
    async () => {
      const model = await load('context_workspace');
      // Where `contextSteerBefore()` looks a page's host up, offline: the `.corp.example` names are on a private network.
      const looked = new Set<string>();
      const net: McpNet = {
        lookup: async (h) => {
          looked.add(h);
          return h.endsWith('.corp.example') ? ['10.0.0.5'] : ['93.184.215.14'];
        },
      };
      // [the command, whether it only prints a whole web page (`pageDumpUrl()`'s shape), whether `context_fetch` could
      // read that page by the URL's text (`fetchableUrl()`)]; the `.corp.example` ones are found private by a lookup.
      const commands: [string, boolean, boolean][] = [
        ['curl https://example.com/docs', true, true],
        ['curl -sSL https://example.com/docs', true, true],
        ['curl --silent --location https://example.com/docs', true, true],
        ['curl -s "https://example.com/search?q=a&page=2"', true, true],
        ['/usr/bin/curl https://example.com/docs', true, true],
        ['wget -qO- https://example.com/docs', true, true],
        ['wget -O - https://example.com/docs', true, true],
        // Pages `context_fetch` could not read: on this computer, on a private network, behind a user or password.
        ['curl http://localhost:3000/', true, false],
        ['curl -s http://127.0.0.1:8080/status', true, false],
        ['curl http://[::1]:8080/', true, false],
        ['wget -qO- http://192.168.1.10/', true, false],
        ['curl http://10.0.0.5/admin', true, false],
        ['curl http://intranet/wiki', true, false],
        ['curl https://printer.local/status', true, false],
        ['curl https://build.internal/logs', true, false],
        ['curl https://router.lan/', true, false],
        ['curl https://nas.home.arpa/', true, false],
        ['curl https://app.test/', true, false],
        ['curl https://wiki.corp.example/page', true, true],
        ['wget -qO- https://wiki.corp.example/page', true, true],
        ['curl https://me:pw@example.com/docs', true, false],
        ['curl https://me@example.com/docs', true, false],
        ['curl https://example.com/api | jq .', false, true],
        ['curl -o page.html https://example.com/docs', false, true],
        ['curl https://example.com/docs > page.html', false, true],
        ['curl -X POST https://example.com/api', false, true],
        ['curl -H "Authorization: Bearer x" https://example.com/api', false, true],
        ['curl https://a.example/docs https://b.example/docs', false, true],
        ['curl https://example.com/docs && rm -rf build', false, true],
        ['curl $URL', false, false],
        ['curl ftp://example.com/file', false, false],
        ['wget https://example.com/docs', false, true],
        ['git log --oneline', false, false],
        ['ls -la', false, false],
      ];
      // `pageDumpUrl()` reads only the URL's text; what a lookup would find is the model's `found_public`.
      const privateName = (command: string) => command.includes('.corp.example');
      for (const [command, dump, byText] of commands) expect(pageDumpUrl(command) !== undefined, command).toBe(dump && byText);
      // The calls, tagged with what the hook can tell at the turn's permission (`hook_fetchable`).
      const callsAt = (full: boolean): [HookCall, Record<string, unknown>][] => [
        ...commands.map(([command, dump, byText]): [HookCall, Record<string, unknown>] => [
          { kind: 'command', tool: 'Bash', command },
          { $: 'HookCommand', page_dump: dump, fetchable: model.hook_fetchable!(full, byText, !privateName(command)) },
        ]),
        [{ kind: 'edit', tool: 'Edit', files: [join(tmpdir(), 'a.ts')] }, { $: 'HookOther' }],
        [{ kind: 'other', tool: 'WebFetch', input: { url: 'https://example.com/docs' } }, { $: 'HookOther' }],
        [{ kind: 'other', tool: 'mcp__relay__context_fetch', input: { url: 'https://example.com/docs' } }, { $: 'HookOther' }],
      ];
      const clis: [Provider, string][] = [
        ['claude', 'HookClaude'],
        ['pi', 'HookPi'],
        ['codex', 'HookProgramBoth'],
        ['copilot', 'HookProgramBoth'],
        ['muse', 'HookProgramReplaces'],
        ['cursor', 'HookNone'],
        ['grok', 'HookNone'],
        ['opencode', 'HookNone'],
      ];
      // The team's hooks: none, ones on edits only, ones on commands (letting them pass, or refusing them).
      const team = (kind: 'edit' | 'command', refuses: boolean): TurnHooks => ({
        program: () => undefined,
        dispose: async () => undefined,
        kinds: () => new Set<HookTools>([kind]),
        budgetSec: () => 5,
        before: async (call) => (refuses && call.kind === kind ? 'The team’s hook refused it.' : undefined),
        after: async () => undefined,
      });
      const teams = [
        { name: 'none', hooks: undefined, covers: false, anyBefore: false, refuses: false },
        { name: 'edits', hooks: team('edit', false), covers: false, anyBefore: true, refuses: false },
        { name: 'commands', hooks: team('command', false), covers: true, anyBefore: true, refuses: false },
        { name: 'commands, refusing', hooks: team('command', true), covers: true, anyBefore: true, refuses: true },
      ];
      // Whether the CLI asks its hooks about a command before running it: Pi where its gate asks (`piGated()`, at full
      // access: Pi has Harness Relay's tools at no other), the others where their before kinds cover commands.
      const asks = (cli: string, hooks: TurnHooks | undefined) =>
        cli === 'HookPi'
          ? piGated({ permission: 'full', ...(hooks ? { hooks } : {}) })
          : Boolean(hooks && (hooks.kinds('before').has('command') || hooks.kinds('before').has('any')));
      // The gateway's grant of a hook program, for a CLI whose hooks are programs (`ToolGateway.hookProgram()`).
      const grant = () => ({ program: { bin: 'node', args: ['hook-shim.js'] }, revoke: () => undefined });
      for (const permission of ['edit', 'full'] as const) {
        const full = permission === 'full';
        const calls = callsAt(full);
        looked.clear();
        // Pi has Harness Relay's tools, and so these hooks, at full access only.
        for (const [provider, cli] of clis.filter(([, c]) => full || c !== 'HookPi'))
          // A CLI with no hooks is given none of the team's either (`turnHooksOf()`).
          for (const t of cli === 'HookNone' ? teams.slice(0, 1) : teams)
            for (const granted of [false, true]) {
              const hooks = withContextHooks(t.hooks, {
                enabled: true,
                provider,
                gatewayGranted: true,
                permission,
                net,
                capture: async () => 'REPLACED',
                ...(granted ? { program: grant } : {}),
              });
              // A hook program can be had: the team's hooks' (of any kind), or the gateway's grant.
              const program = Boolean(t.hooks) || granted;
              // Optional only without the team's hooks (`optional_of`): those never go.
              if (hooks && hooks !== t.hooks)
                expect(Boolean(hooks.optional), JSON.stringify({ provider, team: t.name, granted })).toBe(
                  model.optional_of!(Boolean(t.hooks)),
                );
              const asked = asks(cli, hooks);
              expect(asked, JSON.stringify({ provider, team: t.name })).toBe(model.asked_before!({ $: cli }, t.covers, t.anyBefore));
              for (const [call, tag] of calls) {
                const label = JSON.stringify({ provider, team: t.name, call: call.command ?? call.tool });
                const refused = Boolean(await hooks?.before(call));
                expect(asked && refused, label).toBe(
                  model.context_before_refuses!(t.refuses && call.kind === 'command', { $: cli }, t.covers, t.anyBefore, tag),
                );
              }
              for (const when of ['before', 'after'] as const)
                expect(Boolean(hooks?.kinds(when).has('command')), JSON.stringify({ provider, team: t.name, when, granted })).toBe(
                  model.command_kind_asked!({ $: cli }, { $: when === 'before' ? 'HookBefore' : 'HookAfter' }, t.covers, program),
                );
            }
        // With full access only the page dumps whose URL looked public were looked up, the private names among them;
        // below it, no name at all (`steer_looks_up`).
        expect([...looked].sort(), permission).toEqual(model.steer_looks_up!(full) ? ['example.com', 'wiki.corp.example'] : []);
      }

      // Capture: which outputs are indexed and replaced in the agent's context.
      const db = openDatabase(':memory:');
      try {
        new Store(db).create(ctxChat('ctx-capture', 'edit', tmpdir()));
        const cw = new ContextWorkspaceStore(db);
        const long = 'build log line\n'.repeat(1_000);
        const short = 'x'.repeat(CONTEXT_LIMITS.captureOutputChars);
        let run = 0;
        for (const [provider, cli] of clis)
          for (const t of cli === 'HookNone' ? teams.slice(0, 1) : teams)
            for (const kept of [false, true])
              for (const prints of [false, true])
                for (const again of [false, true])
                  for (const isCommand of [false, true])
                    for (const isContext of [false, true])
                      for (const over of [false, true]) {
                        // Hooks of the turn's own, so that "set aside already this turn" is this call's alone.
                        const hooks = withContextHooks(t.hooks, {
                          enabled: true,
                          provider,
                          gatewayGranted: true,
                          net,
                          capture: (call) => captureCommandOutput(cw, 'ctx-capture', call),
                          program: grant,
                        });
                        const command = prints ? `sed -n '1,900p' build-${run}.log` : `make target-${run}`;
                        run++;
                        const call: HookResult = {
                          kind: isCommand ? 'command' : 'other',
                          tool: isContext ? 'mcp__relay__context_run' : isCommand ? 'Bash' : 'Read',
                          command,
                          output: over ? long : short,
                          ...(kept ? { keepsResult: true } : {}),
                        };
                        // Run once already this turn, and set aside then.
                        if (again) await hooks?.replaceOutput?.({ kind: 'command', tool: 'Bash', command, output: long });
                        expect(
                          (await hooks?.replaceOutput?.(call)) !== undefined,
                          JSON.stringify({ provider, team: t.name, kept, prints, again, isCommand, isContext, over }),
                        ).toBe(model.capture_replaces!({ $: cli }, kept, prints, again && !prints, isCommand, isContext, over));
                      }
      } finally {
        db.close();
      }

      // The note after a long output, where it could not be set aside (a result the call keeps): Codex and Copilot add it
      // to the result, Muse Code would get it in place of the output, so it gets none.
      const long = 'x'.repeat(CONTEXT_LIMITS.nudgeOutputChars + 100);
      const results: [HookResult, boolean, boolean, boolean, boolean][] = [
        [{ kind: 'command', tool: 'Bash', output: long, failed: true }, true, true, false, true],
        [{ kind: 'other', tool: 'Read', output: long }, false, false, false, true],
        [{ kind: 'command', tool: 'mcp__relay__context_run', output: long }, false, true, true, true],
        [{ kind: 'command', tool: 'Bash', output: 'short' }, false, true, false, false],
        ...Array.from({ length: 5 }, (): [HookResult, boolean, boolean, boolean, boolean] => [
          { kind: 'command', tool: 'Bash', output: long },
          false,
          true,
          false,
          true,
        ]),
      ];
      const noted: [Provider, string][] = [
        ['claude', 'HookClaude'],
        ['codex', 'HookProgramBoth'],
        ['copilot', 'HookProgramBoth'],
        ['muse', 'HookProgramReplaces'],
      ];
      for (const [provider, cli] of noted)
        for (const kept of [false, true])
          for (const prints of [false, true]) {
            const hooks = withContextHooks(team('command', false), {
              enabled: true,
              provider,
              gatewayGranted: true,
              net,
              capture: async () => 'REPLACED',
            })!;
            let sent = 0;
            for (const [call, failed, isCommand, isContext, over] of results) {
              const asked: HookResult = {
                ...call,
                command: prints ? "cat build.log | sed -n '1,900p'" : 'make',
                ...(kept ? { keepsResult: true } : {}),
              };
              const fired = /Context workspace tip/.test((await hooks.after(asked)) ?? '');
              expect(fired, JSON.stringify({ provider, kept, prints, sent, tool: call.tool, failed, over })).toBe(
                model.nudge_fires!({ $: cli }, kept, prints, sent, failed, isCommand, isContext, over),
              );
              if (fired) sent++;
            }
            expect(sent, JSON.stringify({ provider, kept, prints })).toBe(cli === 'HookProgramBoth' && kept && !prints ? 3 : 0);
          }

      // A turn whose CLI cannot take its hooks runs again without them only when they were Context workspace's alone.
      for (const optional of [false, true])
        for (const unavailable of [false, true])
          for (const stopped of [false, true]) {
            const stop = new AbortController();
            const tries: boolean[] = [];
            const runOnce = async (o: RunOptions): Promise<RunResult> => {
              tries.push(Boolean(o.hooks));
              if (stopped) stop.abort();
              if (o.hooks) throw unavailable ? new HooksUnavailableError('no hook program') : new AgentRunError('model refused');
              return { sessionId: 's' } as RunResult;
            };
            const hooks: TurnHooks = { ...team('command', false), ...(optional ? { optional: true } : {}) };
            await withoutOptionalHooks(
              {
                bin: 'x',
                env: {},
                prompt: 'hi',
                systemPrompt: '',
                cwd: tmpdir(),
                permission: 'edit',
                onEvent: () => undefined,
                signal: stop.signal,
                hooks,
              },
              runOnce,
            ).catch(() => undefined);
            expect(tries.length === 2, JSON.stringify({ optional, unavailable, stopped })).toBe(
              model.runs_without_hooks!(optional, unavailable, stopped),
            );
          }
    },
  );

  it('lead member agent config matches Bend: which config each lead run uses, and the subagents, workflows and ultracode it may have', async () => {
    const featMod = await load('features');
    const db = openDatabase(':memory:');
    const settings = new SettingsStore(db);
    const tag = (v: unknown) => (v as { $: string }).$;
    const bendKind: Record<LeadRunKind, string> = {
      design: 'LeadDesign',
      review: 'LeadReview',
      approve: 'LeadApprove',
      name: 'LeadName',
      tidy: 'LeadTidy',
      draft: 'LeadDraft',
      'data-draft': 'LeadDataDraft',
      'project-draft': 'LeadProjectDraft',
      suggest: 'LeadSuggest',
      doctor: 'LeadDoctor',
    };
    expect(Object.keys(bendKind).sort()).toEqual([...LEAD_RUN_KINDS].sort());
    for (const kind of LEAD_RUN_KINDS) {
      expect(leadRunForcedAllOff(kind), kind).toBe(featMod.lead_run_forced_all_off!({ $: bendKind[kind] }));
      expect(leadRunMayTurnOn(kind), kind).toBe(featMod.lead_run_may_turn_on!({ $: bendKind[kind] }));
    }
    const perms: { ts: Permission; bend: { $: string } }[] = [
      { ts: 'read-only', bend: { $: 'ReadOnly' } },
      { ts: 'edit', bend: { $: 'Edit' } },
      { ts: 'full', bend: { $: 'Full' } },
    ];
    // A config that leaves out skills, then subagents or not, and turns on workflows and ultracode or not.
    const config = (subagentsOn: boolean, workflows: boolean, ultracode: boolean): LeadNativeConfig => ({
      nativeOff: ['skills', ...(subagentsOn ? [] : (['subagents'] as const))],
      nativeItems: {},
      nativeOn: [...(workflows ? (['workflows'] as const) : []), ...(ultracode ? (['ultracode'] as const) : [])],
    });
    const flags = [false, true];
    for (const p of PROVIDERS) {
      const fullOnly = SUBAGENTS_FULL_ACCESS_ONLY.includes(p);
      for (const hasCustom of flags)
        for (const subagentsOn of flags)
          for (const workflows of flags)
            for (const ultracode of flags) {
              // The account's choices are the other way round from the lead's own, so a run that took the wrong one shows.
              settings.updateAccount(
                p,
                '',
                hasCustom ? config(!subagentsOn, !workflows, ultracode) : config(subagentsOn, workflows, ultracode),
              );
              if (hasCustom) settings.setLead({ provider: p, native: config(subagentsOn, workflows, ultracode) });
              else settings.setLead({ provider: p });
              const base = hasCustom
                ? settings.lead.native!
                : { nativeOff: settings.nativeOff(p), nativeItems: {}, nativeOn: settings.nativeOn(p) };
              const askedSubagents = !base.nativeOff.includes('subagents');
              const askedWorkflows = base.nativeOn.includes('workflows');
              const askedUltracode = base.nativeOn.includes('ultracode');
              // A team member on the same CLI and account never takes the lead's own config.
              expect(tag(featMod.resolve_native_source!({ $: 'RoleMember' }, hasCustom, false))).toBe('SourceAccount');
              expect(settings.runNative(p, undefined, 'full').nativeOff).toEqual(nativeOffFor(p, settings.nativeOff(p)));
              for (const kind of LEAD_RUN_KINDS)
                for (const perm of perms) {
                  const where = `${p} ${kind} ${perm.ts} custom=${hasCustom} sub=${subagentsOn} wf=${workflows} uc=${ultracode}`;
                  const run = settings.leadRunNative(settings.lead, kind, perm.ts);
                  const source = featMod.resolve_native_source!(
                    { $: 'RoleLead' },
                    hasCustom,
                    featMod.lead_run_forced_all_off!({ $: bendKind[kind] }),
                  );
                  if (tag(source) === 'SourceForcedAllOff') {
                    expect(run, where).toEqual({ nativeOff: [...NATIVE_OFF_SUPPORT[p]], nativeItems: {}, nativeOn: [] });
                  } else {
                    expect(tag(source), where).toBe(hasCustom ? 'SourceLeadCustom' : 'SourceAccount');
                    expect(run.nativeOff.includes('skills'), where).toBe(NATIVE_OFF_SUPPORT[p].includes('skills'));
                  }
                  if (NATIVE_OFF_SUPPORT[p].includes('subagents'))
                    expect(!run.nativeOff.includes('subagents'), where).toBe(
                      featMod.run_allows_native_subagents!(source, perm.bend, fullOnly, askedSubagents),
                    );
                  const workflowsOn = run.nativeOn.includes('workflows');
                  if (NATIVE_ON_SUPPORT[p].includes('workflows'))
                    expect(workflowsOn, where).toBe(
                      featMod.run_allows_native_workflows!(
                        source,
                        featMod.lead_run_may_turn_on!({ $: bendKind[kind] }),
                        perm.bend,
                        fullOnly,
                        askedWorkflows,
                      ),
                    );
                  else expect(workflowsOn, where).toBe(false);
                  if (NATIVE_ON_SUPPORT[p].includes('ultracode'))
                    expect(run.nativeOn.includes('ultracode'), where).toBe(
                      featMod.run_allows_ultracode!(workflowsOn, askedUltracode && askedWorkflows),
                    );
                  else expect(run.nativeOn.includes('ultracode'), where).toBe(false);
                }
            }
    }
    db.close();
  });
});
