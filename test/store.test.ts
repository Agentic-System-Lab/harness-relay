import { spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, Conversation, ConversationSchedule, JobPart, MessagePart, TeamPreset } from '../src/shared/types';
import { dataLockFile, lockDataDir, openDatabase, transaction, type Database } from '../src/server/db';
import { prepareProjectInputs, ProjectInputReaders } from '../src/server/projectInputs';
import { projectInputsRoot, protectedReads } from '../src/server/protect';
import type { SecretStore } from '../src/server/secrets';
import { ACCOUNTS_DIR, OPEN_AGENT_ROOTS_ENV, OPEN_HOMES_DIR, SettingsStore } from '../src/server/settings';
import { envSignIn, MODEL_KEY_VARS } from '../src/server/agentEnv';
import { Store } from '../src/server/store';

let dir: string;
let file: string;
let db: Database;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'relay-test-'));
  file = join(dir, 'relay.db');
  db = openDatabase(file);
});

afterEach(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  rmSync(dir, { recursive: true, force: true });
});

function reopen(): Database {
  db.close();
  db = openDatabase(file);
  return db;
}

/** What a rewind to before schema 116 takes away: External Bots tables and conversations/conversation_groups.bot_source. */
const UNDO_SCHEMA_116 =
  'DROP TABLE IF EXISTS external_bot_oauth_pending; DROP TABLE IF EXISTS external_bot_oauth_codes; DROP INDEX IF EXISTS external_bot_tokens_client; DROP TABLE IF EXISTS external_bot_tokens; DROP TABLE IF EXISTS external_bot_clients; ALTER TABLE conversation_groups DROP COLUMN bot_source; ALTER TABLE conversations DROP COLUMN bot_source;';
/** What a rewind to before schema 115 takes away: Labs Proactive tables and indexes, plus what came after (116). */
const UNDO_SCHEMA_115 = `${UNDO_SCHEMA_116} DROP INDEX IF EXISTS idx_proactive_feedback_created; DROP INDEX IF EXISTS idx_proactive_items_state_created; DROP TABLE IF EXISTS proactive_calibration; DROP TABLE IF EXISTS proactive_feedback; DROP TABLE IF EXISTS proactive_items;`;
/** What a rewind to before schema 114 takes away: multi-thread `workspace_ask_threads` and `workspace_ask_messages.thread_id`, restoring singleton `workspace_ask_state` + `workspace_ask_messages`, and what came after (115..116). */
const UNDO_SCHEMA_114 = `${UNDO_SCHEMA_115} DROP INDEX IF EXISTS workspace_ask_messages_by_thread; DROP TABLE IF EXISTS workspace_ask_messages; DROP INDEX IF EXISTS workspace_ask_threads_by_updated; DROP TABLE IF EXISTS workspace_ask_threads; CREATE TABLE IF NOT EXISTS workspace_ask_state (id INTEGER PRIMARY KEY CHECK (id = 1), lead_provider TEXT NOT NULL, lead_name TEXT NOT NULL, updated_at INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS workspace_ask_messages (id TEXT PRIMARY KEY, seq INTEGER NOT NULL, role TEXT NOT NULL CHECK (role IN ('user', 'agent')), text TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('streaming', 'done', 'error', 'aborted')), error TEXT, routes_json TEXT, created_at INTEGER NOT NULL, duration_ms INTEGER, cost_usd REAL, input_tokens INTEGER, output_tokens INTEGER, attachments_json TEXT, resumes INTEGER NOT NULL DEFAULT 0, lang TEXT, notices_json TEXT); CREATE INDEX IF NOT EXISTS workspace_ask_messages_by_seq ON workspace_ask_messages(seq);`;
/** What a rewind to before schema 113 takes away: experience distillation tables (`experience_skills`, `experience_skill_versions`, `experience_patterns`, `experience_dream_runs`, `experience_digests`). */
const UNDO_SCHEMA_113 = `${UNDO_SCHEMA_114} DROP INDEX IF EXISTS experience_digests_updated; DROP TABLE IF EXISTS experience_digests; DROP INDEX IF EXISTS experience_dream_runs_started; DROP TABLE IF EXISTS experience_dream_runs; DROP INDEX IF EXISTS experience_patterns_state; DROP TABLE IF EXISTS experience_patterns; DROP INDEX IF EXISTS experience_skill_versions_skill; DROP TABLE IF EXISTS experience_skill_versions; DROP INDEX IF EXISTS experience_skills_scope; DROP INDEX IF EXISTS experience_skills_state; DROP TABLE IF EXISTS experience_skills;`;
/** What a rewind to before schema 112 takes away: universal workspace ops tables (`action_guard_rules`, `inbound_channels`, `ops_audit_log`). */
const UNDO_SCHEMA_112 = `${UNDO_SCHEMA_113} DROP INDEX IF EXISTS ops_audit_log_created; DROP TABLE IF EXISTS ops_audit_log; DROP INDEX IF EXISTS inbound_channels_enabled; DROP TABLE IF EXISTS inbound_channels; DROP INDEX IF EXISTS action_guard_rules_enabled; DROP TABLE IF EXISTS action_guard_rules;`;
/** What a rewind to before schema 111 takes away: `conversations.tech_depth` and `conversation_groups.task_tech_depth`. */
const UNDO_SCHEMA_111 = `${UNDO_SCHEMA_112} ALTER TABLE conversations DROP COLUMN tech_depth; ALTER TABLE conversation_groups DROP COLUMN task_tech_depth;`;
/** What a rewind to before schema 110 takes away: `project_relays.resumes`, `lang`, and what came after (111..115). */
const UNDO_SCHEMA_110 = `${UNDO_SCHEMA_111} ALTER TABLE project_relays DROP COLUMN resumes; ALTER TABLE project_relays DROP COLUMN lang;`;
/** What a rewind to before schema 109 takes away: `project_ask_messages.suggested_relays_json`. */
const UNDO_SCHEMA_109 = `${UNDO_SCHEMA_110} ALTER TABLE project_ask_messages DROP COLUMN suggested_relays_json;`;
/** What a rewind to before schema 108 takes away: cross-project links, relays, and `project_ledger.shared`. */
const UNDO_SCHEMA_108 = `${UNDO_SCHEMA_109} DROP INDEX IF EXISTS project_relays_thread; DROP INDEX IF EXISTS project_relays_to; DROP INDEX IF EXISTS project_relays_from; DROP TABLE IF EXISTS project_relays; DROP INDEX IF EXISTS project_links_pair; DROP INDEX IF EXISTS project_links_to; DROP INDEX IF EXISTS project_links_from; DROP TABLE IF EXISTS project_links; ALTER TABLE project_ledger DROP COLUMN shared;`;
/** What a rewind to before schema 107 takes away: sidebar group/project pinning and manual ordering columns. */
const UNDO_SCHEMA_107 = `${UNDO_SCHEMA_108} ALTER TABLE conversations DROP COLUMN sort_order; ALTER TABLE conversations DROP COLUMN pin_position; ALTER TABLE conversation_groups DROP COLUMN task_position; ALTER TABLE conversation_groups DROP COLUMN pin_position; ALTER TABLE conversation_groups DROP COLUMN pinned_at;`;
/** What a rewind to before schema 106 takes away: project share columns (`kind`, `group_id`, `tasks`) on `shares`. */
const UNDO_SCHEMA_106 = `${UNDO_SCHEMA_107} ALTER TABLE shares DROP COLUMN tasks; ALTER TABLE shares DROP COLUMN group_id; ALTER TABLE shares DROP COLUMN kind;`;
/** What a rewind to before schema 105 takes away: multi-folder project extra roots column and updated trigger. */
const UNDO_SCHEMA_105 = `${UNDO_SCHEMA_106} DROP TRIGGER IF EXISTS task_updated_group; ALTER TABLE conversation_groups DROP COLUMN task_extra_roots;`;
/** What a rewind to before schema 104 takes away: ask & side follow-up restart-resume and recovery-notice columns. */
const UNDO_SCHEMA_104 = `${UNDO_SCHEMA_105} ALTER TABLE side_follow_up_messages DROP COLUMN notices_json; ALTER TABLE side_follow_up_messages DROP COLUMN lang; ALTER TABLE side_follow_up_messages DROP COLUMN resumes; ALTER TABLE project_ask_messages DROP COLUMN notices_json; ALTER TABLE project_ask_messages DROP COLUMN lang; ALTER TABLE project_ask_messages DROP COLUMN resumes; ALTER TABLE workspace_ask_messages DROP COLUMN notices_json; ALTER TABLE workspace_ask_messages DROP COLUMN lang; ALTER TABLE workspace_ask_messages DROP COLUMN resumes;`;
/** What a rewind to before schema 103 takes away: P2 Wave 5 memory kind/expires_at & background_jobs table. */
const UNDO_SCHEMA_103 = `${UNDO_SCHEMA_104} DROP INDEX IF EXISTS background_jobs_status; DROP TABLE IF EXISTS background_jobs; DROP INDEX IF EXISTS memories_expires; ALTER TABLE memories DROP COLUMN expires_at; ALTER TABLE memories DROP COLUMN kind;`;
/** What a rewind to before schema 102 takes away: P1 Wave 4 tables (`memory_tidy_runs`, `project_ledger`, `expired_approvals`). */
const UNDO_SCHEMA_102 = `${UNDO_SCHEMA_103} DROP INDEX IF EXISTS expired_approvals_active; DROP TABLE IF EXISTS expired_approvals; DROP INDEX IF EXISTS project_ledger_group_state; DROP TABLE IF EXISTS project_ledger; DROP INDEX IF EXISTS memory_tidy_runs_started; DROP TABLE IF EXISTS memory_tidy_runs;`;
/** What a rewind to before schema 101 takes away: P1 Wave 3 memory scope columns & memory_embeddings table. */
const UNDO_SCHEMA_101 = `${UNDO_SCHEMA_102} DROP TABLE IF EXISTS memory_embeddings; DROP INDEX IF EXISTS memories_group; DROP INDEX IF EXISTS memories_norm_cwd; ALTER TABLE memories DROP COLUMN group_id; ALTER TABLE memories DROP COLUMN normalized_cwd;`;
/** What a rewind to before schema 100 takes away: RFC-003 messages.silent and alert_dedupe table. */
const UNDO_SCHEMA_100 = `${UNDO_SCHEMA_101} DROP TABLE IF EXISTS alert_dedupe; ALTER TABLE messages DROP COLUMN silent;`;
/** What a rewind to before schema 99 takes away: RFC-002 reply clock columns, wake_reasons, and agent_task_views. */
const UNDO_SCHEMA_99 = `${UNDO_SCHEMA_100} DROP TABLE IF EXISTS agent_task_views; DROP INDEX IF EXISTS durable_runs_wakes; ALTER TABLE durable_runs DROP COLUMN wake_reasons; ALTER TABLE task_messages DROP COLUMN reminder_of; ALTER TABLE task_messages DROP COLUMN reply_timeout_handed_at; ALTER TABLE task_messages DROP COLUMN reply_timed_out_at;`;
/** What a rewind to before schema 98 takes away: RFC-001 memory columns, indexes, and derived FTS table. */
const UNDO_SCHEMA_98 = `${UNDO_SCHEMA_99} DROP TABLE IF EXISTS memories_fts; DROP INDEX IF EXISTS memories_proposed; DROP INDEX IF EXISTS memories_archived; DROP INDEX IF EXISTS memories_live; DROP INDEX IF EXISTS memories_seq; ALTER TABLE memories DROP COLUMN proposed_at; ALTER TABLE memories DROP COLUMN proposed_reason; ALTER TABLE memories DROP COLUMN proposed_by; ALTER TABLE memories DROP COLUMN proposed_op; ALTER TABLE memories DROP COLUMN archived_at; ALTER TABLE memories DROP COLUMN terms_len; ALTER TABLE memories DROP COLUMN seq;`;
/** What a rewind to before schema 97 takes away: its column, and what came after (98..105), which cannot be added twice. */
const UNDO_SCHEMA_97 = `${UNDO_SCHEMA_98} ALTER TABLE project_ask_messages DROP COLUMN attachments_json;`;
/** What a rewind to before schema 96 takes away: its column, and what came after (97), which cannot be added twice. */
const UNDO_SCHEMA_96 = `${UNDO_SCHEMA_97} ALTER TABLE workspace_ask_messages DROP COLUMN attachments_json;`;
/** What a rewind to before schema 94 takes away: its column, and what came after (96), which cannot be added twice. */
const UNDO_SCHEMA_94 = `${UNDO_SCHEMA_96} ALTER TABLE messages DROP COLUMN compaction;`;
/** What a rewind to before schema 93 takes away: its columns, indexes, and tables, and what came after (94), which cannot be added twice. */
const UNDO_SCHEMA_93 = `${UNDO_SCHEMA_94} DROP INDEX IF EXISTS task_messages_ask; ALTER TABLE task_messages DROP COLUMN to_lead; ALTER TABLE task_messages DROP COLUMN ask_id; DROP INDEX IF EXISTS project_ask_messages_by_thread; DROP INDEX IF EXISTS project_ask_messages_by_group; DROP TABLE IF EXISTS project_ask_messages; DROP INDEX IF EXISTS project_ask_threads_by_group; DROP INDEX IF EXISTS project_ask_threads_by_message; DROP TABLE IF EXISTS project_ask_threads;`;
/** What a rewind to before schema 92 takes away: its indexes, and what came after (93), dropped before earlier columns are dropped. */
const UNDO_SCHEMA_92 = `${UNDO_SCHEMA_93} DROP INDEX IF EXISTS conversations_by_group; DROP INDEX IF EXISTS conversations_by_updated; DROP INDEX IF EXISTS messages_conv_author_seq; DROP INDEX IF EXISTS messages_with_plan; DROP INDEX IF EXISTS notifications_unread; DROP INDEX IF EXISTS schedules_by_made; DROP INDEX IF EXISTS schedules_by_last_chat; DROP INDEX IF EXISTS task_cards_by_conversation; DROP INDEX IF EXISTS cli_sessions_by_created; DROP INDEX IF EXISTS outbox_by_status;`;
/** What a rewind to before schema 91 takes away: its columns, and what came after (92), which cannot be added twice. */
const UNDO_SCHEMA_91 = `${UNDO_SCHEMA_92} ALTER TABLE durable_timers DROP COLUMN generation; ALTER TABLE messages DROP COLUMN card_answer;`;
/** What a rewind to before schema 90 takes away: its columns, and what came after (91), which cannot be added twice. */
const UNDO_SCHEMA_90 = `${UNDO_SCHEMA_91} ALTER TABLE provider_settings DROP COLUMN paused; ALTER TABLE custom_acp_harnesses DROP COLUMN paused;`;
/** What a rewind to before schema 89 takes away: its table and index, and what came after (90). */
const UNDO_SCHEMA_89 = `${UNDO_SCHEMA_90} DROP INDEX IF EXISTS project_brief_syntheses_by_group; DROP TABLE IF EXISTS project_brief_syntheses;`;
/** What a rewind to before schema 88 takes away: its table, and what came after (89). */
const UNDO_SCHEMA_88 = `${UNDO_SCHEMA_89} DROP TABLE IF EXISTS custom_acp_harnesses;`;
/** What a rewind to before schema 87 takes away: its columns, and what came after (88). */
const UNDO_SCHEMA_87 = `${UNDO_SCHEMA_88} DROP INDEX IF EXISTS task_messages_open_reply; ALTER TABLE task_messages DROP COLUMN expect_reply; ALTER TABLE task_messages DROP COLUMN reply_cycle; ALTER TABLE task_messages DROP COLUMN reply_resolved_at;`;
const UNDO_SCHEMA_86 = `${UNDO_SCHEMA_87} ALTER TABLE task_openings DROP COLUMN unattended_source; ALTER TABLE task_openings DROP COLUMN refuse_approvals;`;
/** What a rewind to before schema 85 takes away: its columns, and what came after (86), which cannot be added twice. */
const UNDO_SCHEMA_85 = `${UNDO_SCHEMA_86} ALTER TABLE task_openings DROP COLUMN last_error; ALTER TABLE task_openings DROP COLUMN failed_at;`;
/** What a rewind to before schema 84 takes away: its columns and indexes, and what came after (85), which cannot be added twice. */
const UNDO_SCHEMA_84 = `${UNDO_SCHEMA_85} DROP INDEX IF EXISTS messages_autonomous_created; DROP INDEX IF EXISTS messages_schedule_created; ALTER TABLE messages DROP COLUMN autonomous; ALTER TABLE schedules DROP COLUMN consecutive_failures; ALTER TABLE schedules DROP COLUMN idle_runs;`;
/** What a rewind to before schema 83 takes away: its columns, and what came after (84), which cannot be added twice. */
const UNDO_SCHEMA_83 = `${UNDO_SCHEMA_84} ALTER TABLE task_messages DROP COLUMN from_unattended; ALTER TABLE task_messages DROP COLUMN from_refuse_approvals;`;
/** What a rewind to before schema 82 takes away: its column, and what came after (83), which cannot be added twice. */
const UNDO_SCHEMA_82 = `${UNDO_SCHEMA_83} ALTER TABLE conversation_agents DROP COLUMN follows_lead;`;
/** What a rewind to before schema 81 takes away: its column, and what came after (82), which cannot be added twice. */
const UNDO_SCHEMA_81 = `${UNDO_SCHEMA_82} ALTER TABLE conversations DROP COLUMN task_role;`;
/** What a rewind to before schema 80 takes away: its column, and what came after (81), which cannot be added twice. */
const UNDO_SCHEMA_80 = `${UNDO_SCHEMA_81} ALTER TABLE conversation_groups DROP COLUMN task_lead_review;`;
/** What a rewind to before schema 78 takes away: its columns, and what came after (80), which cannot be added twice. */
const UNDO_SCHEMA_78 = `${UNDO_SCHEMA_80} ALTER TABLE provider_settings DROP COLUMN default_limits; ALTER TABLE provider_accounts DROP COLUMN default_limits;`;
/** What a rewind to before schema 77 takes away: its columns and index, and what came after (78), which cannot be added twice. */
const UNDO_SCHEMA_77 = `${UNDO_SCHEMA_78} DROP INDEX IF EXISTS messages_by_schedule; ALTER TABLE conversations DROP COLUMN budget; ALTER TABLE conversation_groups DROP COLUMN task_budget; ALTER TABLE schedules DROP COLUMN budget; ALTER TABLE messages DROP COLUMN schedule_id;`;
/** What a rewind to before schema 76 takes away: its columns, and what came after (77), which cannot be added twice. */
const UNDO_SCHEMA_76 = `${UNDO_SCHEMA_77} ALTER TABLE task_cards DROP COLUMN evidence; ALTER TABLE task_messages DROP COLUMN handoff; ALTER TABLE conversation_agents DROP COLUMN permission; ALTER TABLE preset_agents DROP COLUMN permission;`;
/** What a rewind to before schema 75 takes away: its column, and what came after (76), which cannot be added twice. */
const UNDO_SCHEMA_75 = `${UNDO_SCHEMA_76} ALTER TABLE task_messages DROP COLUMN from_permission;`;
/** What a rewind to before schema 74 takes away: its columns, and what came after (75–76), which cannot be added twice. */
const UNDO_SCHEMA_74 = `${UNDO_SCHEMA_75} ALTER TABLE conversations DROP COLUMN held_by_stop; ALTER TABLE schedules DROP COLUMN made_id;`;
/** What a rewind to before schema 72 takes away: the columns added since, which cannot be added twice (72 and 74). */
const UNDO_SINCE_SCHEMA_72 = `ALTER TABLE schedules DROP COLUMN held_event; ${UNDO_SCHEMA_74}`;
/**
 * What a rewind to before schema 70 takes away (a project's task review, held messages and first messages), and what
 * came after it that cannot be made twice (72 and 74's columns); 71's and 73's tables are made only when missing.
 */
const UNDO_FROM_SCHEMA_70 = `${UNDO_SINCE_SCHEMA_72} DROP TABLE task_openings; DROP INDEX task_messages_held; ALTER TABLE task_messages DROP COLUMN held; ALTER TABLE conversation_groups DROP COLUMN task_review; ALTER TABLE conversation_groups DROP COLUMN task_start;`;

/** Restore the project tables from schema 54 before replaying migrations against older databases. */
function restoreProjectSchema54(): void {
  db.exec(UNDO_FROM_SCHEMA_70);
  const triggers = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'trigger' AND name GLOB 'task_updated_*'").all();
  for (const { name } of triggers) db.exec(`DROP TRIGGER "${String(name).replace(/"/g, '""')}"`);
  db.exec(`DROP TRIGGER project_goal_review;
           ALTER TABLE messages DROP COLUMN suggested;
           DROP TABLE project_adjustments;
           DROP INDEX task_messages_history;
           DROP INDEX task_messages_pending;
           ALTER TABLE task_messages DROP COLUMN history_order;
           ALTER TABLE task_messages DROP COLUMN handled_at;
           ALTER TABLE task_messages DROP COLUMN to_user;
           ALTER TABLE conversation_groups DROP COLUMN task_updated_at;
           ALTER TABLE task_cards DROP COLUMN source_message_id;
           ALTER TABLE task_cards DROP COLUMN source_thread_id;
           ALTER TABLE messages DROP COLUMN ui_reply;
           ALTER TABLE messages DROP COLUMN decisions; ALTER TABLE schedules DROP COLUMN skills; ALTER TABLE conversations DROP COLUMN resume; ALTER TABLE messages DROP COLUMN interrupted; ALTER TABLE conversation_groups DROP COLUMN task_permission;`);
}

function sampleConversation(): Conversation {
  return {
    id: 'conv-1',
    title: '測試對話',
    createdAt: 1000,
    updatedAt: 2000,
    agents: [
      {
        id: 'a1',
        name: 'Architect',
        provider: 'claude',
        role: '規劃',
        model: 'opus',
        effort: 'high',
        tools: { 'mcp:github': false, memory: true },
      },
      { id: 'a2', name: 'Builder', provider: 'codex', role: '實作' },
    ],
    settings: { mode: 'relay', rounds: 1, maxHops: 6, permission: 'edit', cwd: '/tmp' },
    messages: [],
    agentState: {},
    worktrees: {},
  };
}

const userMsg: ChatMessage = {
  id: 'm1',
  author: { kind: 'user' },
  createdAt: 2100,
  parts: [{ type: 'text', text: '請 @Architect 規劃' }],
  status: 'done',
};

const agentMsg: ChatMessage = {
  id: 'm2',
  author: { kind: 'agent', agentId: 'a1' },
  agentName: 'Architect',
  provider: 'claude',
  createdAt: 2200,
  parts: [
    { type: 'text', text: '先看檔案' },
    { type: 'tool', id: 't1', name: 'Read', detail: 'src/a.ts', kind: 'read', status: 'done' },
    { type: 'tool', id: 't2', name: 'Bash', status: 'error', error: 'Permission to use Bash has been denied' },
    { type: 'text', text: '計畫如下… @Builder' },
  ],
  status: 'done',
  passed: true,
  usageQuestionId: userMsg.id,
  meta: { durationMs: 1234, costUsd: 0.05, inputTokens: 100, outputTokens: 20 },
};

describe('Store (SQLite)', () => {
  it('keeps a follow-up source across a database restart and reads ordinary text unchanged', () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    const followUp: ChatMessage = {
      ...userMsg,
      id: 'q2',
      createdAt: 2300,
      parts: [{ type: 'text', text: 'Why?', followUp: { replyId: agentMsg.id, name: 'Quality' } }],
    };
    // A skill picked with `/` (alone, and with a follow-up) is kept with the text it was sent with.
    const skill = { name: 'harness-relay-doctor', source: 'builtin' as const, agentId: 'a1', agentName: 'Quality' };
    const picked: ChatMessage = { ...userMsg, id: 'q3', createdAt: 2400, parts: [{ type: 'text', text: '/harness-relay-doctor', skill }] };
    const both: ChatMessage = {
      ...userMsg,
      id: 'q4',
      createdAt: 2500,
      parts: [{ type: 'text', text: 'Why?', followUp: { replyId: agentMsg.id, name: 'Quality' }, skill }],
    };
    conv.messages.push(userMsg, agentMsg, followUp, picked, both);
    for (const m of [userMsg, agentMsg, followUp, picked, both]) store.saveMessage(conv.id, m, true);
    expect(new Store(reopen()).get(conv.id)!.messages.map((m) => m.parts)).toEqual([
      userMsg.parts,
      agentMsg.parts,
      followUp.parts,
      picked.parts,
      both.parts,
    ]);
  });

  it('persists decision model stage traces on messages across a database restart', () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    const withDecisions: ChatMessage = {
      ...userMsg,
      decisions: [
        { kind: 'decision', gate: 'firstQuestion', probability: 0.72, threshold: 0.85, passed: false },
        { kind: 'decision', gate: 'leadReview', probability: 0.96, threshold: 0.85, passed: true, outcome: 'skip' },
      ],
    };
    conv.messages.push(withDecisions, agentMsg);
    store.saveMessage(conv.id, withDecisions, true);
    store.saveMessage(conv.id, agentMsg, true);
    const reloaded = new Store(reopen()).get(conv.id)!;
    expect(reloaded.messages[0]?.decisions).toEqual(withDecisions.decisions);
    expect(reloaded.messages[1]?.decisions).toBeUndefined();

    // Corrupt / malformed rows in `messages.decisions` are safely ignored or filtered without throwing.
    db.prepare('UPDATE messages SET decisions = ? WHERE id = ?').run('not-json', withDecisions.id);
    expect(new Store(reopen()).get(conv.id)!.messages[0]?.decisions).toBeUndefined();
    db.prepare('UPDATE messages SET decisions = ? WHERE id = ?').run(
      JSON.stringify([
        { kind: 'wrong', gate: 'firstQuestion', threshold: 0.85, passed: true },
        { kind: 'decision', gate: 'unknownGate', threshold: 0.85, passed: true },
        { kind: 'decision', gate: 'firstQuestion', threshold: 'bad', passed: true },
        { kind: 'decision', gate: 'passGate', threshold: 0.85, passed: true, outcome: 'bogus', round: -1, probability: 0.91 },
      ]),
      withDecisions.id,
    );
    expect(new Store(reopen()).get(conv.id)!.messages[0]?.decisions).toEqual([
      { kind: 'decision', gate: 'passGate', threshold: 0.85, passed: true, probability: 0.91 },
    ]);
  });

  it('recovers recorded lead-authored openings during migration and preserves later messages with the same wording as human', () => {
    const store = new Store(db);
    const prompt = 'Inspect the importer';
    const thread = { title: 'Importer', purpose: 'Review imports', message: prompt };
    for (const id of ['auto', 'review', 'adjust', 'waiting', 'explore']) {
      store.createGroup({ id, name: id });
      store.setTaskGroup(id, true, 'Release');
      const chat = 'chat-' + id;
      const message = (suffix: string): ChatMessage => ({ ...userMsg, id: chat + suffix, parts: [{ type: 'text', text: prompt }] });
      store.create({ ...sampleConversation(), id: chat, messages: [message('1'), message('2')] });
      if (id !== 'waiting' && id !== 'explore') store.recordTask({ scope: 'project-plan', id: chat, digest: chat }, chat, false);
      if (id === 'explore') {
        store.saveSuggestion({
          id: 's',
          topic: 'Imports',
          why: 'A follow-up',
          prompt,
          sources: [],
          state: 'explored',
          read: true,
          conversationId: chat,
          createdAt: 1,
        });
      } else if (id === 'adjust' || id === 'waiting') {
        store.setAdjustments(id, {
          state: 'applying',
          at: 1,
          version: 'v',
          items: [
            { kind: 'add', id: 'other', ...thread, message: 'Unused', reason: 'Unused' },
            { kind: 'add', id: 'selected', ...thread, reason: 'Needed' },
          ],
          launch: { ids: [chat], selected: ['selected'], complete: true },
        });
      } else {
        store.setTaskPlan(id, {
          state: 'starting',
          at: 1,
          version: 'v',
          mode: id === 'auto' ? 'auto' : 'review',
          threads: [thread],
          launch: { ids: [chat], suggested: id === 'auto', complete: true },
        });
      }
    }
    // A legacy exploration whose suggestion has aged out still carries Relay's own opening note.
    store.create({
      ...sampleConversation(),
      id: 'aged-out',
      messages: [
        {
          ...userMsg,
          id: 'origin',
          author: { kind: 'system' },
          parts: [{ type: 'text', text: '首席成員從你的對話裡看到你可能想進一步了解這件事，所以提議探索：過去的討論' }],
        },
        { ...userMsg, id: 'lead-opening' },
        { ...userMsg, id: 'human-follow-up' },
      ],
    });
    db.exec(`DROP TRIGGER project_goal_review; ALTER TABLE project_adjustments DROP COLUMN review_goal;
      ALTER TABLE project_adjustments DROP COLUMN last_acceptance; ALTER TABLE messages DROP COLUMN suggested;
      ALTER TABLE task_cards DROP COLUMN source_message_id; ALTER TABLE task_cards DROP COLUMN source_thread_id;
      ALTER TABLE messages DROP COLUMN ui_reply; ALTER TABLE messages DROP COLUMN decisions; ALTER TABLE schedules DROP COLUMN skills; ALTER TABLE conversations DROP COLUMN resume; ALTER TABLE messages DROP COLUMN interrupted; ALTER TABLE conversation_groups DROP COLUMN task_permission; ${UNDO_FROM_SCHEMA_70} PRAGMA user_version = 57;`);
    const read = new Store(reopen());
    for (const id of ['auto', 'adjust', 'explore', 'review', 'waiting']) {
      expect(read.get('chat-' + id)!.messages.map((m) => m.suggested)).toEqual([
        id === 'review' || id === 'waiting' ? undefined : true,
        undefined,
      ]);
    }
    expect(read.get('chat-auto')!.messages[0]?.openingSource).toBe('project');
    expect(read.get('chat-adjust')!.messages[0]?.openingSource).toBe('project');
    expect(read.get('chat-explore')!.messages[0]?.openingSource).toBe('exploration');
    expect(read.get('aged-out')!.messages.map((m) => m.openingSource)).toEqual([undefined, 'exploration', undefined]);
    expect(read.acceptedAdjustments('adjust')).toEqual({ version: 'v', selected: ['selected'], ids: ['chat-adjust'] });
  });

  it("reads a conversation's working directory, and every one's, without loading them (the computers go by them)", () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    expect(store.cwdOf(conv.id)).toBe(conv.settings.cwd);
    expect(store.cwdOf('missing')).toBeUndefined();
    expect(store.folders()).toContainEqual({ id: conv.id, title: conv.title, cwd: conv.settings.cwd });
  });

  it('round-trips a conversation, its messages and agent sessions', () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    conv.messages.push(userMsg, agentMsg);
    store.saveMessage(conv.id, userMsg);
    store.saveMessage(conv.id, agentMsg, true);
    conv.agentState.a1 = { provider: 'claude', sessionId: 'sess-1', seen: ['m1', 'm2'] };
    store.saveAgentState(conv.id, 'a1', conv.agentState.a1);
    conv.title = '改過的標題';
    store.saveMeta(conv);

    const loaded = new Store(reopen()).get(conv.id);
    expect(loaded).toEqual({ ...conv, agentState: { a1: { provider: 'claude', sessionId: 'sess-1', seen: ['m1', 'm2'] } } });

    // The endpoint a session was made on (schema version 26); none: the CLI's own service.
    new Store(db).saveAgentState(conv.id, 'a1', { provider: 'claude', sessionId: 'sess-2', backend: 'homelab', seen: [] });
    expect(new Store(reopen()).get(conv.id)!.agentState.a1).toEqual({
      provider: 'claude',
      sessionId: 'sess-2',
      backend: 'homelab',
      seen: [],
    });
    new Store(db).saveAgentState(conv.id, 'a1', { provider: 'claude', sessionId: 'sess-3', seen: [] });
    expect(new Store(reopen()).get(conv.id)!.agentState.a1).toEqual({ provider: 'claude', sessionId: 'sess-3', seen: [] });
  });

  it("keeps a tool call's kind, and drops one this server does not know", () => {
    const store = new Store(db);
    const conv = { ...sampleConversation(), messages: [agentMsg] };
    store.create(conv);
    expect(new Store(reopen()).get(conv.id)!.messages[0]!.parts[1]).toEqual({
      type: 'tool',
      id: 't1',
      name: 'Read',
      detail: 'src/a.ts',
      kind: 'read',
      status: 'done',
    });
    // A kind a newer server wrote, and data that is not an object: the call without a kind.
    const setData = db.prepare(`UPDATE message_parts SET data = ? WHERE message_id = 'm2' AND idx = ?`);
    setData.run('{"kind":"teleport"}', 1);
    setData.run('null', 2);
    const parts = new Store(reopen()).get(conv.id)!.messages[0]!.parts;
    expect(parts[1]).toEqual({ type: 'tool', id: 't1', name: 'Read', detail: 'src/a.ts', status: 'done' });
    expect(parts[2]).toEqual({ type: 'tool', id: 't2', name: 'Bash', status: 'error', error: 'Permission to use Bash has been denied' });
  });

  it('saves a branch with the messages it starts with, and where its copied messages end', () => {
    const store = new Store(db);
    const conv: Conversation = {
      ...sampleConversation(),
      messages: [userMsg, agentMsg],
      branch: { fromId: 'conv-0', fromTitle: '原本的對話', afterId: 'm2' },
    };
    store.create(conv);
    const reloaded = new Store(reopen());
    const loaded = reloaded.get(conv.id)!;
    expect(loaded.messages.map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(loaded.messages[1]!.parts).toEqual(agentMsg.parts);
    expect(loaded.branch).toEqual(conv.branch);

    loaded.branch = { ...loaded.branch!, afterId: 'm1' };
    reloaded.saveMeta(loaded);
    expect(new Store(reopen()).get(conv.id)!.branch?.afterId).toBe('m1');
    const again = new Store(db);
    const last = again.get(conv.id)!;
    last.branch = undefined;
    again.saveMeta(last);
    expect(new Store(reopen()).get(conv.id)!.branch).toBeUndefined();

    // One that cannot be read is left out.
    db.prepare('UPDATE conversations SET branch = ? WHERE id = ?').run('{"fromId": 7}', conv.id);
    expect(new Store(reopen()).get(conv.id)!.branch).toBeUndefined();
  });

  it('saves a new conversation with its messages in one step: nothing when a message cannot be written', () => {
    const store = new Store(db);
    const broken = { ...agentMsg, id: 'm9', status: undefined } as unknown as ChatMessage;
    expect(() => store.create({ ...sampleConversation(), messages: [userMsg, broken] })).toThrow();
    expect(new Store(reopen()).get('conv-1')).toBeUndefined();
    expect(db.prepare('SELECT COUNT(*) AS n FROM messages').get()).toEqual({ n: 0 });
  });

  it('persists outstanding and handled requests across restarts and clears them with their project', () => {
    let store = new Store(db);
    for (const id of ['delete', 'demote']) {
      store.createGroup({ id, name: id });
      store.setTaskGroup(id, true, 'Ship', 1000);
      const pending = store.addTaskMessage(id, { toUser: true, text: 'Pick a name' }, 2000);
      const other = store.addTaskMessage(id, { toUser: true, text: 'Review the draft' }, 2100);
      store = new Store(reopen());
      expect(store.taskBoard(id)?.pendingForUser).toEqual([pending, other]);
      expect(store.handleTaskMessage(id, pending.id, 3000)).toBe(true);
      expect(store.handleTaskMessage(id, pending.id, 4000)).toBe(true);
      store = new Store(reopen());
      expect(store.taskBoard(id)).toMatchObject({
        pendingForUser: [other],
        messages: [{ ...pending, handledAt: 3000 }, other],
        updatedAt: 3000,
      });
    }
    store.deleteGroup('delete');
    store.setTaskGroup('demote', false);
    store.setTaskGroup('demote', true, 'Start again');
    store = new Store(reopen());
    expect(store.taskMessages('delete', 'all')).toEqual([]);
    expect(store.taskBoard('demote')).toMatchObject({ pendingForUser: [], messages: [] });
  });

  it('lists project automations and pending schedule proposals from cache and after reopening', () => {
    let store = new Store(db);
    store.createGroup({ id: 'proj', name: 'Morning' });
    store.setTaskGroup('proj', true, 'Say good morning every day at 09:00', 1000);
    store.createGroup({ id: 'other', name: 'Other' });
    store.setTaskGroup('other', true, 'Unrelated', 1000);

    const base = sampleConversation();
    const t1: Conversation = {
      ...base,
      id: 't1',
      title: 'Daily Greeting',
      createdAt: 1000,
      updatedAt: 1500,
      messages: [
        {
          id: 'm-pending',
          author: { kind: 'agent', agentId: 'a1' },
          agentName: 'OldName',
          createdAt: 2000,
          status: 'done',
          parts: [
            { type: 'text', text: 'Here is a schedule.' },
            { type: 'schedule', proposal: { text: 'Say good morning', repeat: { kind: 'daily', time: '09:00' } } },
          ],
        },
        {
          id: 'm-created',
          author: { kind: 'agent', agentId: 'a1' },
          createdAt: 2100,
          status: 'done',
          parts: [{ type: 'schedule', status: 'created', proposal: { text: 'Already created', repeat: { kind: 'daily', time: '08:00' } } }],
        },
        {
          id: 'm-dismissed',
          author: { kind: 'agent', agentId: 'a1' },
          createdAt: 2200,
          status: 'done',
          parts: [{ type: 'schedule', status: 'dismissed', proposal: { text: 'Dismissed', repeat: { kind: 'daily', time: '07:00' } } }],
        },
        {
          id: 'm-empty',
          author: { kind: 'agent', agentId: 'a1' },
          createdAt: 2300,
          status: 'done',
          parts: [{ type: 'schedule', proposal: { text: '', repeat: { kind: 'daily', time: '06:00' } } }],
        },
      ],
    };
    const t2: Conversation = {
      ...base,
      id: 't2',
      title: 'Weekly Digest',
      createdAt: 1100,
      updatedAt: 1600,
      messages: [
        {
          id: 'm-earlier',
          author: { kind: 'agent', agentId: 'a1' },
          createdAt: 1900,
          status: 'done',
          parts: [{ type: 'schedule', proposal: { text: 'Compile digest', repeat: { kind: 'weekly', days: [5], time: '17:00' } } }],
        },
      ],
    };
    const outside: Conversation = {
      ...base,
      id: 'outside',
      title: 'Elsewhere',
      createdAt: 1200,
      updatedAt: 1700,
      messages: [
        {
          id: 'm-outside',
          author: { kind: 'agent', agentId: 'a1' },
          createdAt: 1800,
          status: 'done',
          parts: [{ type: 'schedule', proposal: { text: 'Other project', repeat: { kind: 'daily', time: '10:00' } } }],
        },
      ],
    };
    for (const c of [t1, t2, outside]) store.create(c);
    store.moveToGroup('t1', 'proj');
    store.moveToGroup('t2', 'proj');
    store.moveToGroup('outside', 'other');

    t1.schedule = {
      text: 'Say good morning',
      repeat: { kind: 'daily', time: '09:00' },
      timeZone: 'Asia/Taipei',
      lang: 'zh-TW',
      enabled: true,
      approvals: 'deny',
      missed: 'skip',
      newChat: false,
      updatedAt: 2500,
      nextRunAt: 9000,
      goal: 'Greet every morning',
    };
    store.saveSchedule(t1);
    t2.schedule = {
      text: 'Watch release mail',
      repeat: { kind: 'event', triggers: [{ source: 'mail', account: 'acc', folder: 'INBOX' }] },
      timeZone: 'UTC',
      lang: 'en',
      enabled: true,
      approvals: 'deny',
      missed: 'skip',
      newChat: false,
      updatedAt: 2600,
      watches: [{ key: JSON.stringify(['mail', 'acc', 'INBOX']), checkedAt: 2700, nextCheckAt: 3000, error: 'auth failed' }],
    };
    store.saveSchedule(t2);
    outside.schedule = {
      text: 'Outside schedule',
      repeat: { kind: 'interval', hours: 4 },
      timeZone: 'UTC',
      lang: 'en',
      enabled: true,
      approvals: 'deny',
      missed: 'skip',
      newChat: false,
      updatedAt: 2600,
    };
    store.saveSchedule(outside);

    const expectedAutomations = [
      {
        threadId: 't1',
        threadTitle: 'Daily Greeting',
        text: 'Say good morning',
        goal: 'Greet every morning',
        repeat: { kind: 'daily', time: '09:00' },
        timeZone: 'Asia/Taipei',
        enabled: true,
        nextRunAt: 9000,
      },
      {
        threadId: 't2',
        threadTitle: 'Weekly Digest',
        text: 'Watch release mail',
        repeat: { kind: 'event', triggers: [{ source: 'mail', account: 'acc', folder: 'INBOX' }] },
        timeZone: 'UTC',
        enabled: true,
        watchError: true,
      },
    ];
    const expectedProposals = [
      {
        threadId: 't2',
        threadTitle: 'Weekly Digest',
        messageId: 'm-earlier',
        agentName: 'Architect',
        createdAt: 1900,
        proposal: { text: 'Compile digest', repeat: { kind: 'weekly', days: [5], time: '17:00' } },
      },
      {
        threadId: 't1',
        threadTitle: 'Daily Greeting',
        messageId: 'm-pending',
        agentName: 'Architect',
        createdAt: 2000,
        proposal: { text: 'Say good morning', repeat: { kind: 'daily', time: '09:00' } },
      },
    ];

    // Live cache path (conversations still in memory), including skipping in-progress streaming replies.
    t1.messages.push({
      id: 'm-streaming',
      author: { kind: 'agent', agentId: 'a1' },
      createdAt: 2400,
      status: 'streaming',
      parts: [{ type: 'schedule', proposal: { text: 'Still writing', repeat: { kind: 'daily', time: '06:00' } } }],
    });
    expect(store.taskBoard('proj')?.automations).toEqual(expectedAutomations);
    expect(store.taskBoard('proj')?.scheduleProposals).toEqual(expectedProposals);
    t1.messages.pop();

    // Cold SQLite path (fresh store after reopening).
    store = new Store(reopen());
    expect(store.taskBoard('proj')?.automations).toEqual(expectedAutomations);
    expect(store.taskBoard('proj')?.scheduleProposals).toEqual(expectedProposals);

    // Mixed live-cache + cold-SQLite state: t1 loaded & edited in cache while t2 stays cold on disk.
    const cached1 = store.get('t1')!;
    cached1.schedule = undefined;
    store.saveSchedule(cached1);
    const pendingPart = cached1.messages.find((m) => m.id === 'm-pending')!.parts.find((p) => p.type === 'schedule')!;
    if (pendingPart.type === 'schedule') pendingPart.status = 'dismissed';
    store.saveMessage(
      't1',
      cached1.messages.find((m) => m.id === 'm-pending')!,
      true,
    );
    expect(store.taskBoard('proj')?.automations.map((a) => a.threadId)).toEqual(['t2']);
    expect(store.taskBoard('proj')?.scheduleProposals.map((p) => p.threadId)).toEqual(['t2']);

    // Edge cases on cold SQLite + live cache:
    // - cold streaming message skipped; aborted reply with valid proposal kept
    // - multiple proposals in one task + multiple schedule parts in one message (first wins, matching proposalOf)
    // - removed agent falls back to msg.agentName; non-agent message omits agentName
    const t3: Conversation = {
      ...base,
      id: 't3',
      title: 'Edge Cases',
      createdAt: 1300,
      updatedAt: 1800,
      agents: [], // agent a1 removed -> should fall back to msg.agentName
      messages: [
        {
          id: 'm-aborted',
          author: { kind: 'agent', agentId: 'a1' },
          agentName: 'FallbackBot',
          createdAt: 2600,
          status: 'aborted',
          parts: [
            { type: 'schedule', proposal: { text: 'First part wins', repeat: { kind: 'daily', time: '11:00' } } },
            { type: 'schedule', proposal: { text: 'Second part ignored', repeat: { kind: 'daily', time: '12:00' } } },
          ],
        },
        {
          id: 'm-system',
          author: { kind: 'system' },
          createdAt: 2700,
          status: 'done',
          parts: [{ type: 'schedule', proposal: { text: 'System proposal', repeat: { kind: 'interval', hours: 3 } } }],
        },
      ],
    };
    store.create(t3);
    store.moveToGroup('t3', 'proj');
    const expectedEdgeProposals = [
      {
        threadId: 't2',
        threadTitle: 'Weekly Digest',
        messageId: 'm-earlier',
        agentName: 'Architect',
        createdAt: 1900,
        proposal: { text: 'Compile digest', repeat: { kind: 'weekly', days: [5], time: '17:00' } },
      },
      {
        threadId: 't3',
        threadTitle: 'Edge Cases',
        messageId: 'm-aborted',
        agentName: 'FallbackBot',
        createdAt: 2600,
        proposal: { text: 'First part wins', repeat: { kind: 'daily', time: '11:00' } },
      },
      {
        threadId: 't3',
        threadTitle: 'Edge Cases',
        messageId: 'm-system',
        createdAt: 2700,
        proposal: { text: 'System proposal', repeat: { kind: 'interval', hours: 3 } },
      },
    ];
    expect(store.taskBoard('proj')?.scheduleProposals).toEqual(expectedEdgeProposals);
    store = new Store(reopen());
    // Also insert a synthetic cold streaming row directly into SQLite (bypassing Store startup recovery) to verify SQLite filter.
    db.prepare(
      `INSERT INTO messages (id, conversation_id, seq, author_kind, agent_id, agent_name, provider, created_at, status)
       VALUES ('m-cold-stream', 't3', 99, 'agent', 'a1', 'Bot', 'claude', 2800, 'streaming')`,
    ).run();
    db.prepare(`INSERT INTO message_parts (message_id, idx, type, data) VALUES ('m-cold-stream', 0, 'schedule', ?)`).run(
      JSON.stringify({ proposal: { text: 'Cold streaming', repeat: { kind: 'daily', time: '13:00' } } }),
    );
    expect(store.taskBoard('proj')?.scheduleProposals).toEqual(expectedEdgeProposals);

    // Deleting a task removes both its automation and proposals from the board.
    store.delete('t3');
    expect(store.taskBoard('proj')?.scheduleProposals.map((p) => p.threadId)).toEqual(['t2']);

    // Removing a task from the project drops both its automation and pending proposal from the board.
    store.moveToGroup('t2', null);
    expect(store.taskBoard('proj')?.automations).toEqual([]);
    expect(store.taskBoard('proj')?.scheduleProposals).toEqual([]);
  });

  it('persists a project default permission level across reopening and keeps it when demoted', () => {
    let store = new Store(db);
    store.createGroup({ id: 'perm', name: 'Read Only Project' });
    store.setTaskGroup('perm', true, 'Audit logs', 1000, { permission: 'read-only' });
    expect(store.getGroup('perm')?.task?.permission).toBe('read-only');
    expect(store.taskBoard('perm')?.permission).toBe('read-only');

    // Editing goal alone leaves the saved permission intact.
    store.setTaskGroup('perm', true, 'Audit security logs', 2000);
    store = new Store(reopen());
    expect(store.getGroup('perm')?.task?.permission).toBe('read-only');
    expect(store.taskBoard('perm')?.permission).toBe('read-only');

    // Demoting keeps the permission for re-promotion.
    store.setTaskGroup('perm', false);
    store = new Store(reopen());
    expect(store.getGroup('perm')).toMatchObject({ keptGoal: 'Audit security logs', keptPermission: 'read-only' });

    // Unknown stored values are ignored cleanly.
    db.prepare('UPDATE conversation_groups SET task_permission = ? WHERE id = ?').run('bogus', 'perm');
    store = new Store(reopen());
    expect(store.getGroup('perm')?.keptPermission).toBeUndefined();
  });

  it('persists a project default leadReview toggle across reopening and keeps it when demoted', () => {
    let store = new Store(db);
    store.createGroup({ id: 'lr', name: 'Reviewed Project' });
    store.setTaskGroup('lr', true, 'Ship safely', 1000, { leadReview: true });
    expect(store.getGroup('lr')?.task?.leadReview).toBe(true);
    expect(store.taskBoard('lr')?.leadReview).toBe(true);

    // Goal-only update preserves leadReview.
    store.setTaskGroup('lr', true, 'Ship very safely', 2000);
    store = new Store(reopen());
    expect(store.getGroup('lr')?.task?.leadReview).toBe(true);
    expect(store.taskBoard('lr')?.leadReview).toBe(true);

    // Demoting keeps keptLeadReview for re-promotion.
    store.setTaskGroup('lr', false);
    store = new Store(reopen());
    expect(store.getGroup('lr')).toMatchObject({ keptGoal: 'Ship very safely', keptLeadReview: true });

    // Re-promoting with leadReview: false clears it cleanly.
    store.setTaskGroup('lr', true, 'Ship very safely', 3000, { leadReview: false });
    store = new Store(reopen());
    expect(store.getGroup('lr')?.task?.leadReview).toBeUndefined();
    expect(store.taskBoard('lr')?.leadReview).toBeUndefined();
  });

  it('backfills project activity from creation, cards, messages, plans and chats on upgrade', () => {
    const store = new Store(db);
    for (const group of ['created', 'cards', 'messages', 'plan', 'chats', 'plain']) {
      store.createGroup({ id: group, name: group });
      if (group !== 'plain') store.setTaskGroup(group, true, 'Work', 1000);
    }
    store.addTaskCard('cards', { title: 'Check', status: 'todo', author: { kind: 'user' } }, 3000);
    store.addTaskMessage('messages', { text: 'Ready' }, 4000);
    store.setTaskPlan('plan', { state: 'planning', mode: 'review', at: 5000 });
    const chat = { ...sampleConversation(), updatedAt: 6000 };
    store.create(chat);
    store.moveToGroup(chat.id, 'chats');
    restoreProjectSchema54();
    db.exec('PRAGMA user_version = 54');
    const migrated = new Store(reopen());
    expect(['created', 'cards', 'messages', 'plan', 'chats', 'plain'].map((id) => migrated.taskBoard(id)?.updatedAt)).toEqual([
      1000,
      3000,
      4000,
      5000,
      6000,
      undefined,
    ]);
  });

  it('persists effective project changes across reads, retries, deletion, reopening and conversion', () => {
    let now = 1000;
    // Triggers and store methods take the same controlled wall time.
    db.function('unixepoch', (_subsec) => now / 1000);
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      let store = new Store(db);
      store.createGroup({ id: 'g', name: 'Launch' });
      store.setTaskGroup('g', true, 'Ship', 1000);
      const updated = () => store.taskBoard('g')!.updatedAt;
      expect(updated()).toBe(1000);
      function change(act: () => void) {
        const before = updated();
        now += 100;
        act();
        expect(updated()).toBe(now);
        expect(updated()).toBeGreaterThan(before);
      }
      function unchanged(act: () => void) {
        const before = updated();
        now += 100;
        act();
        expect(updated()).toBe(before);
      }
      const chat = sampleConversation();
      store.create(chat);
      const attachments = [{ name: 'brief', mimeType: 'text/plain', bytes: Buffer.from('hello') }];
      const plan = { state: 'planning' as const, mode: 'review' as const, at: 2000 };
      change(() => store.renameGroup('g', 'Renamed'));
      change(() => store.setTaskGoal('g', 'Review'));
      change(() => store.setTaskRoot('g', '/project'));
      change(() => store.setTaskGroup('g', true, undefined, Date.now(), { attachments }));
      change(() => store.setTaskPlan('g', plan));
      change(() => store.moveToGroup(chat.id, 'g'));
      change(() => store.setTaskPurpose(chat.id, 'Research', 'user'));
      change(() => store.setTaskUnshared(chat.id, true));
      unchanged(() => {
        store.taskBoard('g');
        store.listGroups();
        store.renameGroup('g', 'Renamed');
        store.setTaskGroup('g', true, 'Review', Date.now(), { root: '/project', attachments });
        store.setTaskPlan('g', plan);
        store.moveToGroup(chat.id, 'g');
        store.setTaskPurpose(chat.id, 'Research', 'user');
        store.setTaskUnshared(chat.id, true);
        store.saveMeta(chat);
      });
      const card = store.addTaskCard('g', { title: 'Read', author: { kind: 'user' }, status: 'todo' })!;
      unchanged(() => store.updateTaskCard('g', card.id, { title: 'Read', status: 'todo' }, Date.now() + 10000));
      change(() => store.updateTaskCard('g', card.id, { status: 'done' }));
      change(() => store.deleteTaskCard('g', card.id));
      change(() => store.addTaskMessage('g', { text: 'Discuss' }));
      change(() => store.markTaskRead(chat.id, store.newestTaskSeq('g')));
      change(() => store.delete(chat.id));
      const last = updated();
      now -= 500;
      store.renameGroup('g', 'Renamed after clock correction');
      expect(updated()).toBe(last);
      store = new Store(reopen());
      expect(updated()).toBe(last);
      store.setTaskGroup('g', false);
      expect(store.taskBoard('g')).toBeUndefined();
      store.setTaskGroup('g', true, 'Start fresh', last + 5000);
      expect(store.taskBoard('g')).toMatchObject({ since: last + 5000, updatedAt: last + 5000 });
    } finally {
      clock.mockRestore();
    }
  });

  it('keeps auto team and whether to ask, and turns auto team on for conversations from before it was per question', () => {
    const store = new Store(db);
    const conv = sampleConversation();
    conv.settings = { ...conv.settings, autoTeam: true, autoConfirm: true };
    store.create(conv);
    const fixed = { ...sampleConversation(), id: 'conv-2' };
    store.create(fixed);
    expect(new Store(reopen()).get(conv.id)!.settings).toMatchObject({ autoTeam: true, autoConfirm: true });
    expect(new Store(db).get(fixed.id)!.settings.autoTeam).toBeUndefined();

    // A database from before schema version 13: every conversation gets auto team, none skips asking.
    restoreProjectSchema54();
    db.exec(`DROP TABLE project_attachments;
             ALTER TABLE conversations DROP COLUMN task_unshared; ALTER TABLE messages DROP COLUMN task_wake; ALTER TABLE conversation_groups DROP COLUMN task_root; ALTER TABLE conversation_groups DROP COLUMN task_plan; DROP TABLE task_cards; DROP TABLE task_messages; ALTER TABLE conversation_groups DROP COLUMN task_since; ALTER TABLE conversation_groups DROP COLUMN task_goal; ALTER TABLE conversations DROP COLUMN task_purpose; ALTER TABLE conversations DROP COLUMN task_purpose_by; ALTER TABLE conversations DROP COLUMN task_read_seq; ALTER TABLE conversations DROP COLUMN task_joined_seq; DROP TABLE suggestions; DROP TABLE cli_sessions; ALTER TABLE messages DROP COLUMN usage_question_id; ALTER TABLE messages DROP COLUMN auto_fix; ALTER TABLE provider_settings DROP COLUMN native_on; ALTER TABLE provider_accounts DROP COLUMN native_on; ALTER TABLE model_backends DROP COLUMN model_limits; ALTER TABLE conversations DROP COLUMN steer; ALTER TABLE messages DROP COLUMN steered; ALTER TABLE conversation_agents DROP COLUMN limits; ALTER TABLE preset_agents DROP COLUMN limits;
             ALTER TABLE conversations DROP COLUMN auto_confirm;
             ALTER TABLE schedules DROP COLUMN new_chat; ALTER TABLE schedules DROP COLUMN last_chat_id;
             DROP TABLE shares; ALTER TABLE conversations DROP COLUMN branch;
             DROP TABLE memories; DROP TABLE schedule_attachments; DROP TABLE task_requests; DROP TABLE push_subscriptions; DROP TABLE secrets; ALTER TABLE conversations DROP COLUMN lead_review; ALTER TABLE messages DROP COLUMN review; ALTER TABLE conversations DROP COLUMN pinned_at; DROP TABLE notifications; ALTER TABLE schedules DROP COLUMN goal; ALTER TABLE schedules DROP COLUMN tracking; ALTER TABLE schedules DROP COLUMN hook; ALTER TABLE schedules DROP COLUMN hook_hash; ALTER TABLE messages DROP COLUMN event; ALTER TABLE messages DROP COLUMN tracked; ALTER TABLE schedules DROP COLUMN watch; ALTER TABLE schedules DROP COLUMN command; ALTER TABLE schedules DROP COLUMN command_only; ALTER TABLE messages DROP COLUMN event_source; ALTER TABLE conversations DROP COLUMN checks; ALTER TABLE presets DROP COLUMN checks; ALTER TABLE messages DROP COLUMN checks; DROP TABLE check_baselines; DROP TABLE outbox; DROP TABLE auth_sessions; DROP TABLE auth_codes;
             DROP TABLE provider_accounts; ALTER TABLE provider_settings DROP COLUMN account_label;
             ALTER TABLE conversation_agents DROP COLUMN account; ALTER TABLE preset_agents DROP COLUMN account;
             ALTER TABLE agent_sessions DROP COLUMN account;
             ALTER TABLE conversations DROP COLUMN extra_cwds; ALTER TABLE messages DROP COLUMN more_changes;
             DROP TABLE model_backends; ALTER TABLE agent_sessions DROP COLUMN permission; ALTER TABLE agent_sessions DROP COLUMN by_cli; ALTER TABLE provider_settings DROP COLUMN sandbox_terminal;
             DROP TABLE deleted_endpoints; ALTER TABLE agent_sessions DROP COLUMN backend;
             PRAGMA user_version = 12;`);
    const migrated = new Store(reopen());
    expect(migrated.get(fixed.id)!.settings).toMatchObject({ autoTeam: true });
    expect(migrated.get(fixed.id)!.settings.autoConfirm).toBeUndefined();
    expect(migrated.get(conv.id)!.settings.autoConfirm).toBeUndefined();
  });

  it("keeps whether the lead agent reviews the team's replies, and its reviews", () => {
    const store = new Store(db);
    const conv = sampleConversation();
    conv.settings = { ...conv.settings, leadReview: true };
    store.create(conv);
    const review: ChatMessage = {
      id: 'review-1',
      author: { kind: 'system' },
      createdAt: 5,
      status: 'done',
      parts: [],
      review: {
        status: 'ready',
        lead: { provider: 'claude' },
        summary: 'Fine.',
        highlights: [{ kind: 'verify', note: 'Check it.', messageId: 'm2', agentName: 'Bob', quote: 'done' }],
        nextSteps: [{ text: 'Ship it', by: 'user' }],
        replyIds: ['m2'],
      },
      meta: { durationMs: 1200, costUsd: 0.01 },
    };
    conv.messages.push(review);
    store.saveMessage(conv.id, review, true);
    const reopened = new Store(reopen());
    const again = reopened.get(conv.id)!;
    expect(again.settings.leadReview).toBe(true);
    expect(again.messages.at(-1)).toMatchObject({ id: 'review-1', review: review.review, meta: review.meta });

    again.settings = { ...again.settings, leadReview: undefined };
    reopened.saveMeta(again);
    expect(new Store(reopen()).get(conv.id)!.settings.leadReview).toBeUndefined();

    // "Approve for me" is kept with Edit only, also when a row says otherwise.
    const saveSettings = (settings: Partial<Conversation['settings']>) => {
      const s = new Store(reopen());
      const c = s.get(conv.id)!;
      c.settings = { ...c.settings, ...settings };
      s.saveMeta(c);
      return new Store(reopen()).get(conv.id)!.settings;
    };
    expect(saveSettings({ permission: 'edit', approvals: 'auto' })).toMatchObject({ permission: 'edit', approvals: 'auto' });
    expect(saveSettings({ permission: 'read-only', approvals: 'auto' })).not.toHaveProperty('approvals');
    expect(saveSettings({ permission: 'full', approvals: 'auto' })).not.toHaveProperty('approvals');
  });

  it('keeps whether the conversation steers, and whose running turns a message went into', () => {
    const store = new Store(db);
    const conv = sampleConversation();
    conv.settings = { ...conv.settings, steer: true };
    store.create(conv);
    const steered: ChatMessage = {
      id: 'steered-1',
      author: { kind: 'user' },
      createdAt: 6,
      status: 'done',
      parts: [{ type: 'text', text: 'also the tests' }],
      queued: true,
      steered: ['a1', 'a2'],
    };
    conv.messages.push(steered);
    store.saveMessage(conv.id, steered, true);
    const reopened = new Store(reopen());
    const again = reopened.get(conv.id)!;
    expect(again.settings.steer).toBe(true);
    expect(again.messages.at(-1)).toMatchObject({ id: 'steered-1', queued: true, steered: ['a1', 'a2'] });
    // A message that went into no turn has none.
    expect(again.messages.filter((m) => m.id !== 'steered-1').every((m) => m.steered === undefined)).toBe(true);

    again.settings = { ...again.settings, steer: undefined };
    reopened.saveMeta(again);
    expect(new Store(reopen()).get(conv.id)!.settings.steer).toBeUndefined();
  });

  it('finds what a ready review says (its summary, notes, quotes and steps), not its JSON', () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    const review: ChatMessage = {
      id: 'review-s',
      author: { kind: 'system' },
      createdAt: 5,
      status: 'done',
      parts: [],
      review: {
        status: 'ready',
        lead: { provider: 'claude' },
        summary: 'The migration is half done.',
        highlights: [{ kind: 'risk', note: 'Rollback is untested.', quote: 'drop the column' }],
        nextSteps: [{ text: 'Write the rollback', by: 'team', message: 'Please add a rollback script' }],
      },
    };
    conv.messages.push(review);
    store.saveMessage(conv.id, review, true);
    for (const words of ['half done', 'rollback untested', 'drop the column', 'rollback script']) {
      const [hit] = store.search(words);
      expect(hit, words).toMatchObject({ id: conv.id, matches: 1 });
    }
    expect(store.search('rollback')[0]!.snippet).toContain('ollback');
    // Words with quotes or backslashes, which its JSON escapes, are found too.
    const quoted: ChatMessage = {
      ...review,
      id: 'review-q',
      review: { status: 'ready', lead: { provider: 'claude' }, summary: 'Run "npm test" in C:\\Users\\me first.' },
    };
    conv.messages.push(quoted);
    store.saveMessage(conv.id, quoted, true);
    for (const words of ['test"', '"npm test"', 'C:\\Users', 'Users\\me']) expect(store.search(words), words).toHaveLength(1);
    // Its JSON's keys and values that are not text are not what it says.
    expect(store.search('highlights')).toEqual([]);
    expect(store.search('nextSteps')).toEqual([]);
    // A review that failed says nothing to find.
    const failed: ChatMessage = {
      ...review,
      id: 'review-f',
      review: { status: 'failed', lead: { provider: 'claude' }, error: 'quota exhausted' },
    };
    conv.messages.push(failed);
    store.saveMessage(conv.id, failed, true);
    expect(store.search('quota exhausted')).toEqual([]);
  });

  it('keeps a review the server stopped during, as stopped, with where it started reading', () => {
    const store = new Store(db);
    const conv = sampleConversation();
    conv.settings = { ...conv.settings, leadReview: true };
    store.create(conv);
    const review: ChatMessage = {
      id: 'review-2',
      author: { kind: 'system' },
      createdAt: 6,
      status: 'streaming',
      parts: [],
      review: { status: 'reviewing', lead: { provider: 'claude' }, replyIds: ['m2'], fromId: 'm1' },
    };
    conv.messages.push(review);
    store.saveMessage(conv.id, review, true);
    const after = new Store(reopen()).get(conv.id)!.messages.at(-1)!;
    expect(after.status).toBe('aborted');
    expect(after.review).toEqual(review.review);
  });

  it('keeps message order and updates a streaming message in place', () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    const live: ChatMessage = { ...agentMsg, id: 'm3', parts: [{ type: 'text', text: 'Hel' }], status: 'streaming', passed: undefined };
    conv.messages.push(userMsg, live);
    store.saveMessage(conv.id, userMsg, true);
    store.saveMessage(conv.id, live, true);
    (live.parts[0] as { text: string }).text += 'lo';
    live.status = 'done';
    store.saveMessage(conv.id, live, true);

    const loaded = new Store(reopen()).get(conv.id)!;
    expect(loaded.messages.map((m) => m.id)).toEqual(['m1', 'm3']);
    expect(loaded.messages[1]!.parts).toEqual([{ type: 'text', text: 'Hello' }]);
    expect(loaded.messages[1]!.status).toBe('done');
  });

  it('keeps the files attached to a user message', () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    const msg: ChatMessage = {
      id: 'm9',
      author: { kind: 'user' },
      createdAt: 9,
      status: 'done',
      parts: [
        { type: 'text', text: 'see attached' },
        { type: 'attachment', id: 'f1', name: 'shot.png', mimeType: 'image/png', size: 1234 },
      ],
    };
    conv.messages.push(msg);
    store.saveMessage(conv.id, msg, true);
    expect(new Store(reopen()).get(conv.id)!.messages.at(-1)!.parts).toEqual(msg.parts);
  });

  it('marks messages left streaming by a crashed server as aborted', () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    const live: ChatMessage = { ...agentMsg, id: 'm4', status: 'streaming' };
    conv.messages.push(live);
    store.saveMessage(conv.id, live, true);

    expect(new Store(reopen()).get(conv.id)!.messages[0]!.status).toBe('aborted');
  });

  it('marks the replies a stop of the server cut off (schema 67), and moves where turns stood and a run in flight into run records (schema 71)', () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    const live: ChatMessage = { ...agentMsg, id: 'm7', status: 'streaming' };
    const stopped: ChatMessage = { ...agentMsg, id: 'm8', status: 'aborted' };
    const cut: ChatMessage = { ...agentMsg, id: 'm9', status: 'aborted', interrupted: true };
    conv.messages.push(live, stopped, cut);
    for (const m of [live, stopped, cut]) store.saveMessage(conv.id, m, true);
    const chat = { ...sampleConversation(), id: 'conv-2' };
    store.create(chat);
    const schedule: ConversationSchedule = {
      text: 'check CI',
      repeat: { kind: 'daily', time: '09:00' },
      timeZone: 'UTC',
      lang: 'zh-TW',
      enabled: true,
      approvals: 'deny',
      missed: 'skip',
      newChat: true,
      updatedAt: 7,
      goal: 'CI passes',
      tracking: { status: 'working', notes: [{ at: 3, status: 'working', text: 'on it', agent: 'Alice' }] },
    };
    chat.schedule = schedule;
    store.saveSchedule(chat);
    const resume = {
      mode: 'relay',
      active: ['a1'],
      rest: [{ agentId: 'a2', handedBy: 'Architect' }],
      participants: [],
      round: 1,
      rounds: 1,
      hopsLeft: 4,
      lang: 'en',
      at: 5,
    };
    // As a server before schema 71 left them: where the turns stood on the conversation, the run in flight on its schedule.
    db.exec(`${UNDO_SINCE_SCHEMA_72} DROP TABLE cli_session_grants; DROP TABLE run_events; DROP TABLE durable_signals; DROP TABLE durable_timers;
             DROP TABLE durable_runs; PRAGMA user_version = 70;`);
    db.prepare('UPDATE conversations SET resume = ? WHERE id = ?').run(JSON.stringify({ ...resume, resumes: 1, clean: true }), conv.id);
    db.prepare('UPDATE schedules SET tracking = ? WHERE conversation_id = ?').run(
      JSON.stringify({ ...schedule.tracking, inFlight: { due: 9, attempt: 2, chatId: conv.id } }),
      chat.id,
    );

    const after = new Store(reopen());
    const byId = (id: string) => after.get(conv.id)!.messages.find((m) => m.id === id)!;
    // Left streaming: cut off when the server stopped. A user's Stop stays a Stop.
    expect(byId('m7')).toMatchObject({ status: 'aborted', interrupted: true });
    expect(byId('m8').interrupted).toBeUndefined();
    expect(byId('m9')).toMatchObject({ status: 'aborted', interrupted: true });
    const runs = after.durable.interruptedRuns();
    expect(runs).toHaveLength(1);
    // A conversation has one run at a time: where its turns stood (with its restarts so far) is the one kept.
    expect(runs[0]).toMatchObject({
      conversationId: conv.id,
      status: 'running',
      phase: 'turns',
      origin: 'user',
      resumes: 1,
      clean: true,
      checkpoint: { resume, lang: 'en', at: 5 },
    });
    expect(db.prepare('SELECT count(*) AS n FROM conversations WHERE resume IS NOT NULL').get()).toEqual({ n: 0 });
    // The run in flight left its schedule, which keeps the rest of its tracking.
    expect(after.get(chat.id)!.schedule!.tracking).toEqual(schedule.tracking);
    expect(
      String((db.prepare('SELECT tracking FROM schedules WHERE conversation_id = ?').get(chat.id) as { tracking: string }).tracking),
    ).not.toContain('inFlight');

    // A run in flight in a chat with no record of where its turns stood: a record of its own, tracked.
    const third = { ...sampleConversation(), id: 'conv-3' };
    after.create(third);
    third.schedule = { ...schedule };
    after.saveSchedule(third);
    db.exec(`${UNDO_SINCE_SCHEMA_72} DROP TABLE cli_session_grants; DROP TABLE run_events; DROP TABLE durable_signals; DROP TABLE durable_timers;
             DROP TABLE durable_runs; PRAGMA user_version = 70;`);
    db.prepare('UPDATE schedules SET tracking = ? WHERE conversation_id = ?').run(
      JSON.stringify({ ...schedule.tracking, inFlight: { due: 9, attempt: 2, chatId: conv.id } }),
      chat.id,
    );
    // One whose chat is gone, and one that cannot be read, are dropped.
    db.prepare('UPDATE schedules SET tracking = ? WHERE conversation_id = ?').run(
      JSON.stringify({ ...schedule.tracking, inFlight: { due: 9, attempt: 0, chatId: 'gone' } }),
      third.id,
    );
    db.prepare("UPDATE conversations SET resume = '{not json' WHERE id = ?").run(third.id);
    const again = new Store(reopen());
    expect(again.durable.interruptedRuns()).toEqual([
      expect.objectContaining({
        conversationId: conv.id,
        origin: 'schedule',
        resumes: 0,
        clean: false,
        checkpoint: { tracking: { sourceId: chat.id, due: 9, attempt: 2, retries: true }, lang: 'zh-TW', at: 7 },
      }),
    ]);
    expect(again.durable.inFlight(again.durable.interruptedRuns()[0]!.id)).toEqual({
      sourceId: chat.id,
      due: 9,
      attempt: 2,
      retries: true,
    });
    expect(again.get(third.id)!.schedule!.tracking).toEqual(schedule.tracking);
  });

  it('migrates notifications to allow project group_id targets while preserving existing conversation notifications (schema 68)', () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    store.addNotification({ id: 'n-old', conversationId: conv.id, kind: 'done', agent: 'Architect', text: 'Ready', createdAt: 10 });
    db.exec(`
      CREATE TABLE notifications_v67 (
        id              TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        kind            TEXT NOT NULL,
        agent           TEXT,
        text            TEXT,
        created_at      INTEGER NOT NULL,
        read_at         INTEGER
      );
      INSERT INTO notifications_v67 (id, conversation_id, kind, agent, text, created_at, read_at)
        SELECT id, conversation_id, kind, agent, text, created_at, read_at FROM notifications;
      DROP TABLE notifications;
      ALTER TABLE notifications_v67 RENAME TO notifications;
      CREATE INDEX notifications_by_conversation ON notifications(conversation_id);
      ALTER TABLE conversation_groups DROP COLUMN task_permission;
      ${UNDO_FROM_SCHEMA_70}
      PRAGMA user_version = 67;
    `);
    const migrated = new Store(reopen());
    expect(migrated.notifications()).toEqual([
      {
        id: 'n-old',
        conversationId: conv.id,
        title: conv.title,
        kind: 'done',
        agent: 'Architect',
        text: 'Ready',
        createdAt: 10,
        read: false,
      },
    ]);
    migrated.createGroup({ id: 'g-mig', name: 'Migrated project' });
    migrated.setTaskGroup('g-mig', true, 'Keep moving');
    expect(migrated.addNotification({ id: 'n-proj', groupId: 'g-mig', kind: 'adjustments', text: 'Add task', createdAt: 20 })).toEqual({
      id: 'n-proj',
      groupId: 'g-mig',
      title: 'Migrated project',
      kind: 'adjustments',
      text: 'Add task',
      createdAt: 20,
      read: false,
    });
  });

  it('expires the approvals a crashed server left waiting, so no card offers to answer them', () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    const approval = (id: string, status: 'pending' | 'allowed') => ({
      type: 'approval' as const,
      id,
      kind: 'command' as const,
      detail: 'npm test',
      status,
    });
    const live: ChatMessage = {
      ...agentMsg,
      id: 'm5',
      status: 'streaming',
      parts: [{ type: 'text', text: 'working' }, approval('p1', 'pending'), approval('p2', 'allowed')],
    };
    const done: ChatMessage = { ...agentMsg, id: 'm6', status: 'done', parts: [approval('p3', 'pending')] };
    conv.messages.push(live, done);
    store.saveMessage(conv.id, live, true);
    store.saveMessage(conv.id, done, true);

    const after = new Store(reopen()).get(conv.id)!.messages;
    const parts = after.find((m) => m.id === 'm5')!.parts;
    expect(after.find((m) => m.id === 'm5')!.status).toBe('aborted');
    expect(parts.map((p) => (p.type === 'approval' ? p.status : p.type))).toEqual(['text', 'expired', 'allowed']);
    expect(parts[1]).toMatchObject({ detail: 'npm test', kind: 'command' });
    // Only in replies the crash cut off.
    expect(after.find((m) => m.id === 'm6')!.parts[0]).toMatchObject({ status: 'pending' });
  });

  it("keeps a hand-over of the browser with its reply, and ends one a crashed server left waiting or in the user's hands", () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    const handover = (id: string, status: 'pending' | 'active' | 'done') => ({
      type: 'handover' as const,
      id,
      reason: 'Sign in to the dashboard',
      url: 'https://example.com/login',
      modes: ['window' as const, 'screencast' as const],
      windowAt: 'server' as const,
      status,
      ...(status === 'done' ? { mode: 'screencast' as const, note: 'Signed in' } : { deadline: 1234 }),
    });
    const live: ChatMessage = { ...agentMsg, id: 'm7', status: 'streaming', parts: [handover('h1', 'pending'), handover('h2', 'active')] };
    const done: ChatMessage = { ...agentMsg, id: 'm8', status: 'done', parts: [handover('h3', 'done')] };
    conv.messages.push(live, done);
    store.saveMessage(conv.id, live, true);
    store.saveMessage(conv.id, done, true);

    const after = new Store(reopen()).get(conv.id)!.messages;
    expect(after.find((m) => m.id === 'm7')!.parts).toEqual(
      [
        { ...handover('h1', 'pending'), status: 'expired', ended: 'turn', deadline: undefined },
        { ...handover('h2', 'active'), status: 'expired', ended: 'turn', deadline: undefined },
      ].map(({ deadline: _d, ...p }) => p),
    );
    expect(after.find((m) => m.id === 'm8')!.parts).toEqual([handover('h3', 'done')]);
  });

  it("keeps an interactive command's card, and says a run a stopped server left running stopped", () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    const session = {
      state: 'running' as const,
      startedAt: 1,
      endsAt: 2,
      inWorkdir: false,
      output: 'Password: ',
      urls: [],
      codes: [],
      helper: 'on' as const,
      asking: { id: 'q1', prompt: 'Password:' },
    };
    const msg: ChatMessage = {
      ...agentMsg,
      id: 'm7',
      status: 'done',
      parts: [
        {
          type: 'interactive',
          id: 'i1',
          folder: '/w',
          run: 'npm login',
          workdir: true,
          configFiles: ['.npmrc'],
          status: 'started',
          session,
        },
        { type: 'interactive', id: 'i2', folder: '/w', run: 'gh auth login', configFiles: [], blocked: 'automation', status: 'proposed' },
      ],
    };
    conv.messages.push(msg);
    store.saveMessage(conv.id, msg, true);
    const [running, proposed] = new Store(reopen()).get(conv.id)!.messages.find((m) => m.id === 'm7')!.parts;
    expect(running).toEqual({
      type: 'interactive',
      id: 'i1',
      folder: '/w',
      run: 'npm login',
      workdir: true,
      configFiles: ['.npmrc'],
      status: 'started',
      session: { ...session, state: 'stopped', asking: undefined },
    });
    expect(proposed).toMatchObject({ id: 'i2', blocked: 'automation', status: 'proposed', configFiles: [] });
  });

  it("keeps a background job's card, says one a stopped server left running stopped, and keeps a job's wake message", () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    const job = (id: string, o: Partial<JobPart> = {}): JobPart => ({
      type: 'job',
      id,
      name: 'train',
      command: 'python train.py',
      cwd: '/w',
      outDir: `/d/jobs/c/${id}/out`,
      logFile: `/d/jobs/c/${id}/output.log`,
      sandboxed: true,
      status: 'running',
      startedAt: 1,
      timeoutMin: 60,
      tail: 'epoch 1',
      wake: true,
      lang: 'en',
      ...o,
    });
    const ended = job('job-2', { status: 'succeeded', endedAt: 9, exitCode: 0, metrics: { cv: 0.8, best: true, note: 'x' }, woke: 'woke' });
    const msg: ChatMessage = { ...agentMsg, id: 'm9', status: 'done', parts: [job('job-1'), ended] };
    const wake: ChatMessage = {
      id: 'w1',
      author: { kind: 'user' },
      createdAt: 2,
      parts: [{ type: 'text', text: '@A ended' }],
      status: 'done',
      event: 'The background job ended.',
      eventSource: 'job',
    };
    const command: ChatMessage = { ...wake, id: 'w2', scheduled: true, event: 'found', eventSource: 'command' };
    conv.messages.push(msg, wake, command);
    for (const m of [msg, wake, command]) store.saveMessage(conv.id, m, true);
    // Said in the language of the turn that started it, whatever the server starts in.
    const after = new Store(reopen()).get(conv.id)!.messages;
    const [running, done] = after.find((m) => m.id === 'm9')!.parts as JobPart[];
    expect(running).toEqual({
      ...job('job-1'),
      status: 'stopped',
      reason: 'Harness Relay stopped while it ran.',
      woke: 'none',
      endedAt: expect.any(Number),
    });
    expect(done).toEqual(ended);
    expect(after.find((m) => m.id === 'w1')).toMatchObject({ event: 'The background job ended.', eventSource: 'job' });
    // A schedule's fixed command's finding keeps where it came from too.
    expect(after.find((m) => m.id === 'w2')).toMatchObject({ event: 'found', eventSource: 'command' });
  });

  it("keeps a note's card of a fixed command whose code changed, and whether it was approved since", () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    const msg: ChatMessage = {
      id: 'n1',
      author: { kind: 'system' },
      createdAt: 5,
      status: 'done',
      parts: [
        { type: 'text', text: 'The automation did not run the fixed command "post".' },
        { type: 'command-changed', commandId: 'c1', name: 'post', changed: ['post.py'] },
        { type: 'command-changed', commandId: 'c2', name: 'check', changed: ['a.py', 'b.py'], approved: true },
      ],
    };
    conv.messages.push(msg);
    store.saveMessage(conv.id, msg, true);
    const parts = new Store(reopen()).get(conv.id)!.messages.find((m) => m.id === 'n1')!.parts;
    expect(parts.slice(1)).toEqual(msg.parts.slice(1));
  });

  it('ends the tool calls a crashed server left running, so no row shows them running forever', () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    const tool = (id: string, status: 'running' | 'done') => ({ type: 'tool' as const, id, name: 'Shell', detail: 'npm test', status });
    const live: ChatMessage = { ...agentMsg, id: 'm7', status: 'streaming', parts: [tool('t1', 'running'), tool('t2', 'done')] };
    // Left by an older server, which marked the reply aborted but not its rows.
    const old: ChatMessage = { ...agentMsg, id: 'm8', status: 'aborted', parts: [tool('t3', 'running')] };
    const done: ChatMessage = { ...agentMsg, id: 'm9', status: 'done', parts: [tool('t4', 'running')] };
    conv.messages.push(live, old, done);
    for (const m of [live, old, done]) store.saveMessage(conv.id, m, true);

    const after = new Store(reopen()).get(conv.id)!.messages;
    const statuses = (id: string) => after.find((m) => m.id === id)!.parts.map((p) => (p.type === 'tool' ? p.status : p.type));
    expect(after.find((m) => m.id === 'm7')!.status).toBe('aborted');
    expect(statuses('m7')).toEqual(['error', 'done']);
    expect(after.find((m) => m.id === 'm7')!.parts[0]).toMatchObject({ name: 'Shell', detail: 'npm test' });
    expect(statuses('m8')).toEqual(['error']);
    // Only in replies the crash cut off.
    expect(statuses('m9')).toEqual(['running']);
  });

  it('deletes a conversation with all its rows', () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    conv.messages.push(agentMsg);
    store.saveMessage(conv.id, agentMsg, true);
    store.saveAgentState(conv.id, 'a1', { provider: 'claude', sessionId: 's', seen: ['m2'] });
    store.delete(conv.id);

    for (const table of ['conversations', 'conversation_agents', 'messages', 'message_parts', 'agent_sessions', 'agent_seen']) {
      const { n } = db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number };
      expect(n, table).toBe(0);
    }
    expect(store.get(conv.id)).toBeUndefined();
  });

  it('lists conversations newest first with their team', () => {
    const store = new Store(db);
    store.create({ ...sampleConversation(), id: 'old', updatedAt: 1 });
    store.create({ ...sampleConversation(), id: 'new', updatedAt: 5 });
    const list = store.list(() => false);
    expect(list.map((c) => c.id)).toEqual(['new', 'old']);
    expect(list[0]!.agents).toEqual([
      { name: 'Architect', provider: 'claude' },
      { name: 'Builder', provider: 'codex' },
    ]);
  });

  it("lists each conversation's latest agent reply, which and how it ended, from memory and from the database", () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    expect(store.list(() => false)[0]).not.toHaveProperty('lastReplyId');
    const live = store.get(conv.id)!;
    live.messages.push(userMsg, agentMsg, { ...userMsg, id: 'm3', createdAt: 2300 });
    for (const m of live.messages) store.saveMessage(conv.id, m, true);
    expect(store.list(() => false)[0]).toMatchObject({ lastStatus: 'done', lastReplyId: 'm2' });
    store.flushAll();
    expect(new Store(db).list(() => false)[0]).toMatchObject({ lastStatus: 'done', lastReplyId: 'm2' });
  });

  it('lists the working directories in use once each, the most recently used first', () => {
    const store = new Store(db);
    const at = (id: string, cwd: string, updatedAt: number) =>
      store.create({ ...sampleConversation(), id, updatedAt, settings: { ...sampleConversation().settings, cwd } });
    expect(store.listCwds()).toEqual([]);
    at('a', '/work/a', 1);
    at('b', '/work/b', 2);
    at('c', '/work/a', 3);
    at('d', '/work/c', 0);
    expect(store.listCwds()).toEqual(['/work/a', '/work/b', '/work/c']);
  });

  it('lists every working directory of each conversation, once each, the most recently used first', () => {
    const store = new Store(db);
    const at = (id: string, cwd: string, extraCwds: string[] | undefined, updatedAt: number) =>
      store.create({
        ...sampleConversation(),
        id,
        updatedAt,
        settings: { ...sampleConversation().settings, cwd, ...(extraCwds ? { extraCwds } : {}) },
      });
    at('a', '/work/a', ['/work/docs', '/work/b'], 1);
    at('b', '/work/b', undefined, 2);
    at('c', '/work/c', ['/work/docs'], 0);
    expect(store.listCwds()).toEqual(['/work/b', '/work/a', '/work/docs', '/work/c']);
  });

  it("keeps a conversation's other working directories, a turn's changes in each repository and each repository's worktree", () => {
    const store = new Store(db);
    const conv = sampleConversation();
    conv.settings = { ...conv.settings, extraCwds: ['/docs', '/infra'] };
    store.create(conv);
    const files = (path: string) => [{ path, status: 'M' as const, added: 1, deleted: 0 }];
    const turn: ChatMessage = {
      ...agentMsg,
      changes: [
        { root: '/tmp', base: 'a', head: 'b', files: files('x.ts'), isolated: true, branch: 'relay/c/A' },
        { root: '/docs', base: 'c', head: 'd', files: files('guide.md'), isolated: true, branch: 'relay/c/A' },
      ],
    };
    conv.messages.push(turn);
    store.saveMessage(conv.id, turn, true);
    const wt = (root: string, path: string) => ({ root, path, branch: 'relay/c/A', base: 'b0', needsReset: false });
    store.saveWorktree(conv.id, 'a1', wt('/tmp', '/wt/a1'));
    store.saveWorktree(conv.id, 'a1', wt('/docs', '/wt/a1-docs'));
    store.saveWorktree(conv.id, 'a1', { ...wt('/docs', '/wt/a1-docs'), needsReset: true });
    store.saveWorktree(conv.id, 'a1', wt('/old', '/wt/a1-old'));
    store.deleteWorktree(conv.id, 'a1', '/old');

    const loaded = new Store(reopen()).get(conv.id)!;
    expect(loaded.settings.extraCwds).toEqual(['/docs', '/infra']);
    expect(loaded.messages[0]!.changes).toEqual(turn.changes);
    expect(loaded.worktrees.a1).toEqual([wt('/tmp', '/wt/a1'), { ...wt('/docs', '/wt/a1-docs'), needsReset: true }]);

    // One folder again: none after it.
    loaded.settings = { ...loaded.settings, extraCwds: undefined };
    new Store(db).saveMeta(loaded);
    expect(new Store(reopen()).get(conv.id)!.settings).not.toHaveProperty('extraCwds');
  });

  it('keeps the worktrees made before version 21, and reads a turn of one repository as before', () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    const turn: ChatMessage = { ...agentMsg, changes: [{ root: '/tmp', base: 'a', head: 'b', files: [], isolated: false }] };
    conv.messages.push(turn);
    store.saveMessage(conv.id, turn, true);
    // A database from before version 21: one worktree per agent, and no extra_cwds or more_changes.
    restoreProjectSchema54();
    db.exec(`DROP TABLE project_attachments;
             ALTER TABLE conversations DROP COLUMN task_unshared; ALTER TABLE messages DROP COLUMN task_wake; ALTER TABLE conversation_groups DROP COLUMN task_root; ALTER TABLE conversation_groups DROP COLUMN task_plan; DROP TABLE task_cards; DROP TABLE task_messages; ALTER TABLE conversation_groups DROP COLUMN task_since; ALTER TABLE conversation_groups DROP COLUMN task_goal; ALTER TABLE conversations DROP COLUMN task_purpose; ALTER TABLE conversations DROP COLUMN task_purpose_by; ALTER TABLE conversations DROP COLUMN task_read_seq; ALTER TABLE conversations DROP COLUMN task_joined_seq; DROP TABLE suggestions; DROP TABLE cli_sessions; ALTER TABLE messages DROP COLUMN usage_question_id; ALTER TABLE messages DROP COLUMN auto_fix; ALTER TABLE provider_settings DROP COLUMN native_on; ALTER TABLE provider_accounts DROP COLUMN native_on; ALTER TABLE model_backends DROP COLUMN model_limits; ALTER TABLE conversations DROP COLUMN steer; ALTER TABLE messages DROP COLUMN steered; ALTER TABLE conversation_agents DROP COLUMN limits; ALTER TABLE preset_agents DROP COLUMN limits;
             DROP TABLE agent_worktrees;
             CREATE TABLE agent_worktrees (
               conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
               agent_id TEXT NOT NULL, repo_root TEXT NOT NULL, path TEXT NOT NULL, branch TEXT NOT NULL,
               base_commit TEXT NOT NULL, needs_reset INTEGER NOT NULL DEFAULT 0,
               PRIMARY KEY (conversation_id, agent_id));
             INSERT INTO agent_worktrees VALUES ('conv-1', 'a1', '/tmp', '/wt/a1', 'relay/c/Architect', 'b0', 1);
             ALTER TABLE conversations DROP COLUMN extra_cwds; ALTER TABLE messages DROP COLUMN more_changes;
             DROP TABLE model_backends; ALTER TABLE agent_sessions DROP COLUMN permission; ALTER TABLE agent_sessions DROP COLUMN by_cli; ALTER TABLE provider_settings DROP COLUMN sandbox_terminal;
             DROP TABLE deleted_endpoints; DROP TABLE memories; DROP TABLE schedule_attachments; DROP TABLE task_requests; DROP TABLE push_subscriptions; DROP TABLE secrets; ALTER TABLE conversations DROP COLUMN lead_review; ALTER TABLE messages DROP COLUMN review; ALTER TABLE conversations DROP COLUMN pinned_at; DROP TABLE notifications; ALTER TABLE schedules DROP COLUMN goal; ALTER TABLE schedules DROP COLUMN tracking; ALTER TABLE schedules DROP COLUMN hook; ALTER TABLE schedules DROP COLUMN hook_hash; ALTER TABLE messages DROP COLUMN event; ALTER TABLE messages DROP COLUMN tracked; ALTER TABLE schedules DROP COLUMN watch; ALTER TABLE schedules DROP COLUMN command; ALTER TABLE schedules DROP COLUMN command_only; ALTER TABLE messages DROP COLUMN event_source; ALTER TABLE conversations DROP COLUMN checks; ALTER TABLE presets DROP COLUMN checks; ALTER TABLE messages DROP COLUMN checks; DROP TABLE check_baselines; DROP TABLE outbox; ALTER TABLE agent_sessions DROP COLUMN backend;
             PRAGMA user_version = 20;`);
    const migrated = new Store(reopen()).get(conv.id)!;
    expect(migrated.worktrees).toEqual({
      a1: [{ root: '/tmp', path: '/wt/a1', branch: 'relay/c/Architect', base: 'b0', needsReset: true }],
    });
    expect(migrated.settings).not.toHaveProperty('extraCwds');
    expect(migrated.messages[0]!.changes).toEqual(turn.changes);
  });

  // backendThrough uses main's numbering: 21 has no model backends, 22–26 add them in stages.
  // Unreleased builds used the same version numbers for different schemas.
  it.each([
    { build: 'with accounts', version: 25, backendThrough: 26 },
    { build: 'with accounts', version: 22, backendThrough: 23 },
    { build: 'before accounts', version: 22, backendThrough: 25 },
    { build: 'before accounts', version: 19, backendThrough: 22 },
    { build: 'main', version: 21, backendThrough: 21 },
  ])('upgrades database version $version ($build) and keeps its data', ({ build, version, backendThrough }) => {
    const conv = sampleConversation();
    new Store(db).create(conv);
    const schemaVersion = () => db.prepare('PRAGMA user_version').get()!.user_version;
    const tableColumns = () =>
      db
        .prepare(
          `SELECT t.name AS table_name, c.name AS column_name, c.pk
                  FROM sqlite_schema AS t JOIN pragma_table_info(t.name) AS c
                  WHERE t.type = 'table' AND t.name != 'memories_fts' AND t.name NOT LIKE 'memories_fts_%'
                  ORDER BY t.name, c.name`,
        )
        .all();
    const latestVersion = schemaVersion();
    const latestColumns = tableColumns();

    transaction(db, () => {
      restoreProjectSchema54();
      db.exec(`DROP TABLE project_attachments;
               ALTER TABLE conversations DROP COLUMN task_unshared; ALTER TABLE messages DROP COLUMN task_wake; ALTER TABLE conversation_groups DROP COLUMN task_root; ALTER TABLE conversation_groups DROP COLUMN task_plan; DROP TABLE task_cards; DROP TABLE task_messages; ALTER TABLE conversation_groups DROP COLUMN task_since; ALTER TABLE conversation_groups DROP COLUMN task_goal; ALTER TABLE conversations DROP COLUMN task_purpose; ALTER TABLE conversations DROP COLUMN task_purpose_by; ALTER TABLE conversations DROP COLUMN task_read_seq; ALTER TABLE conversations DROP COLUMN task_joined_seq; DROP TABLE suggestions; DROP TABLE cli_sessions; ALTER TABLE messages DROP COLUMN usage_question_id;
               ALTER TABLE messages DROP COLUMN auto_fix;
               ALTER TABLE provider_settings DROP COLUMN native_on;
               ALTER TABLE provider_accounts DROP COLUMN native_on;
               ALTER TABLE model_backends DROP COLUMN model_limits;
               ALTER TABLE conversations DROP COLUMN steer;
               ALTER TABLE messages DROP COLUMN steered;
               ALTER TABLE conversation_agents DROP COLUMN limits;
               ALTER TABLE preset_agents DROP COLUMN limits;
               DROP TABLE memories;
               DROP TABLE schedule_attachments;
               DROP TABLE task_requests;
               DROP TABLE push_subscriptions;
               DROP TABLE secrets;
               ALTER TABLE conversations DROP COLUMN lead_review;
               ALTER TABLE messages DROP COLUMN review;
               ALTER TABLE conversations DROP COLUMN pinned_at;
               DROP TABLE notifications;
               ALTER TABLE schedules DROP COLUMN goal;
               ALTER TABLE schedules DROP COLUMN tracking;
               ALTER TABLE schedules DROP COLUMN hook;
               ALTER TABLE schedules DROP COLUMN hook_hash;
               ALTER TABLE messages DROP COLUMN event;
               ALTER TABLE messages DROP COLUMN tracked;
               ALTER TABLE schedules DROP COLUMN watch;
               ALTER TABLE schedules DROP COLUMN command;
               ALTER TABLE schedules DROP COLUMN command_only;
               ALTER TABLE messages DROP COLUMN event_source;
               ALTER TABLE conversations DROP COLUMN checks;
               ALTER TABLE presets DROP COLUMN checks;
               ALTER TABLE messages DROP COLUMN checks;
               DROP TABLE check_baselines;
               DROP TABLE outbox;`);
      if (build !== 'main') {
        // These builds kept one worktree per agent, before main's migration 21.
        db.exec(`DROP TABLE agent_worktrees;
                 CREATE TABLE agent_worktrees (
                   conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
                   agent_id TEXT NOT NULL, repo_root TEXT NOT NULL, path TEXT NOT NULL, branch TEXT NOT NULL,
                   base_commit TEXT NOT NULL, needs_reset INTEGER NOT NULL DEFAULT 0,
                   PRIMARY KEY (conversation_id, agent_id));
                 ALTER TABLE conversations DROP COLUMN extra_cwds;
                 ALTER TABLE messages DROP COLUMN more_changes;`);
      }
      if (build === 'before accounts') {
        db.exec(`DROP TABLE provider_accounts;
                 ALTER TABLE provider_settings DROP COLUMN account_label;
                 ALTER TABLE conversation_agents DROP COLUMN account;
                 ALTER TABLE preset_agents DROP COLUMN account;
                 ALTER TABLE agent_sessions DROP COLUMN account;`);
      }
      if (backendThrough < 22) db.exec('DROP TABLE model_backends');
      if (backendThrough < 23) db.exec('ALTER TABLE agent_sessions DROP COLUMN permission');
      if (backendThrough < 24) db.exec('ALTER TABLE agent_sessions DROP COLUMN by_cli');
      if (backendThrough < 25) db.exec('ALTER TABLE provider_settings DROP COLUMN sandbox_terminal');
      if (backendThrough < 26) {
        db.exec('DROP TABLE deleted_endpoints; ALTER TABLE agent_sessions DROP COLUMN backend;');
      } else {
        db.exec("INSERT INTO deleted_endpoints (id, deleted_at) VALUES ('oldlab', 1)");
      }
      db.prepare("INSERT INTO agent_worktrees VALUES (?, 'a1', '/tmp', '/wt/a1', 'relay/c/Architect', 'b0', 0)").run(conv.id);
      db.exec(`PRAGMA user_version = ${version}`);
    });

    reopen();
    expect(schemaVersion()).toBe(latestVersion);
    expect(tableColumns()).toEqual(latestColumns);
    expect(db.prepare('SELECT id FROM deleted_endpoints').all()).toEqual(backendThrough === 26 ? [{ id: 'oldlab' }] : []);
    expect(new Store(db).get(conv.id)!.worktrees).toEqual({
      a1: [{ root: '/tmp', path: '/wt/a1', branch: 'relay/c/Architect', base: 'b0', needsReset: false }],
    });
  });

  it.each([62, 63])('adds missing messages.ui_reply when meetings ran at early version %i', (version) => {
    const conv = sampleConversation();
    new Store(db).create(conv);
    const latestVersion = Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
    const hasUiReply = () => Boolean(db.prepare("SELECT 1 FROM pragma_table_info('messages') WHERE name = 'ui_reply'").get());

    db.exec(
      `ALTER TABLE messages DROP COLUMN ui_reply; ALTER TABLE messages DROP COLUMN decisions; ALTER TABLE schedules DROP COLUMN skills; ALTER TABLE conversations DROP COLUMN resume; ALTER TABLE messages DROP COLUMN interrupted; ALTER TABLE conversation_groups DROP COLUMN task_permission; ${UNDO_FROM_SCHEMA_70} PRAGMA user_version = ${version};`,
    );
    expect(hasUiReply()).toBe(false);

    reopen();
    expect(Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(latestVersion);
    expect(hasUiReply()).toBe(true);

    // Saving a message after repair succeeds without ERR_SQLITE_ERROR.
    const store = new Store(db);
    const msg = {
      id: 'm1',
      author: { kind: 'user' as const },
      parts: [{ type: 'text' as const, text: 'hello' }],
      createdAt: 1,
      status: 'done' as const,
    };
    const loaded = store.get(conv.id)!;
    loaded.messages.push(msg);
    store.saveMessage(conv.id, msg, true);
    expect(new Store(reopen()).get(conv.id)!.messages.map((m) => m.id)).toEqual(['m1']);
  });

  it('reopens an accepted request with its original result until its conversation is deleted', () => {
    const conv = sampleConversation();
    const request = { scope: 'new', id: 'a'.repeat(32), digest: 'first' };
    const store = new Store(db);
    store.create(conv, request);
    expect(store.taskReceipt(request)?.queued).toBeNull();
    store.recordTask(request, conv.id, false);
    const again = new Store(reopen());
    expect(again.taskReceipt(request)).toEqual({ conversationId: conv.id, digest: 'first', queued: 0 });
    again.delete(conv.id);
    expect(again.taskReceipt(request)).toBeUndefined();
  });

  it('reopens automation attachment metadata and its original bytes, then deletes both with the schedule', () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    const bytes = Uint8Array.from([0, 255, 1]);
    store.setSchedule(
      conv,
      {
        text: 'check',
        repeat: { kind: 'manual' },
        timeZone: 'UTC',
        lang: 'en',
        enabled: true,
        approvals: 'deny',
        missed: 'skip',
        newChat: false,
        updatedAt: 1,
      },
      [{ name: 'input.bin', mimeType: 'application/octet-stream', bytes }],
      [],
    );
    const again = new Store(reopen());
    const loaded = again.get(conv.id)!;
    expect(loaded.schedule!.attachments).toEqual([
      { type: 'attachment', name: 'input.bin', mimeType: 'application/octet-stream', size: 3, id: expect.any(String) },
    ]);
    expect([...again.scheduleFileData(conv.id)][0]!.bytes).toEqual(bytes);
    delete loaded.schedule;
    again.saveSchedule(loaded);
    expect([...again.scheduleFileData(conv.id)]).toEqual([]);
  });

  it("keeps an automation's attached folder with its files, counts them, and removes them with it", () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    const schedule: ConversationSchedule = {
      text: 'check',
      repeat: { kind: 'manual' },
      timeZone: 'UTC',
      lang: 'en',
      enabled: true,
      approvals: 'deny',
      missed: 'skip',
      newChat: false,
      updatedAt: 1,
    };
    const folder = {
      name: 'notes',
      mimeType: 'inode/directory',
      bytes: new Uint8Array(0),
      files: [
        { path: 'a.md', bytes: Uint8Array.from([1, 2]) },
        { path: 'sub/.hidden', bytes: Uint8Array.from([3, 4, 5]) },
      ],
    };
    const file = { name: 'input.bin', mimeType: 'application/octet-stream', bytes: Uint8Array.from([9]) };
    store.setSchedule(conv, { ...schedule }, [file, folder], []);
    // Saved again (a retried save), the folder is not added twice.
    store.setSchedule(conv, { ...schedule }, [folder], []);
    const again = new Store(reopen());
    const loaded = again.get(conv.id)!;
    expect(loaded.schedule!.attachments).toEqual([
      { type: 'attachment', id: expect.any(String), name: 'input.bin', mimeType: 'application/octet-stream', size: 1 },
      { type: 'attachment', id: expect.any(String), name: 'notes', mimeType: 'inode/directory', size: 5, files: 2 },
    ]);
    const data = [...again.scheduleFileData(conv.id)];
    expect(data).toHaveLength(2);
    expect(data[0]).toEqual({ ...file, bytes: expect.anything() });
    expect(data[0]!.files).toBeUndefined();
    expect(data[1]!.name).toBe('notes');
    expect(data[1]!.files!.map((f) => [f.path, [...f.bytes]])).toEqual([
      ['a.md', [1, 2]],
      ['sub/.hidden', [3, 4, 5]],
    ]);
    // Another folder of the same name with other contents is another folder.
    const other = { ...folder, files: [{ path: 'a.md', bytes: Uint8Array.from([7]) }] };
    again.setSchedule(loaded, { ...schedule }, [other], []);
    expect(again.get(conv.id)!.schedule!.attachments).toHaveLength(3);
    // Removing the folder removes its files.
    const folderId = loaded.schedule!.attachments![1]!.id;
    again.setSchedule(loaded, { ...schedule }, [], [folderId]);
    expect(again.get(conv.id)!.schedule!.attachments!.map((a) => a.files)).toEqual([undefined, 1]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM schedule_attachments WHERE folder = ?').get(folderId)).toEqual({ n: 0 });
  });

  it('refuses an automation whose files and folders together are more than one message may attach', () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    const schedule: ConversationSchedule = {
      text: 'check',
      repeat: { kind: 'manual' },
      timeZone: 'UTC',
      lang: 'en',
      enabled: true,
      approvals: 'deny',
      missed: 'skip',
      newChat: false,
      updatedAt: 1,
    };
    const big = (name: string) => ({ name, mimeType: 'application/octet-stream', bytes: new Uint8Array(15 * 1024 * 1024) });
    // Nine files of 15 MB: 135 MB, within 200 MB; a folder of 75 MB more is not.
    store.setSchedule(
      conv,
      { ...schedule },
      Array.from({ length: 9 }, (_, i) => big(`f${i}`)),
      [],
    );
    const folder = {
      name: 'more',
      mimeType: 'inode/directory',
      bytes: new Uint8Array(0),
      files: Array.from({ length: 5 }, (_, i) => ({ path: `p${i}`, bytes: new Uint8Array(15 * 1024 * 1024) })),
    };
    expect(() => store.setSchedule(conv, { ...schedule }, [folder], [])).toThrow(/200 MB/);
    // Nothing of it was kept.
    expect(store.get(conv.id)!.schedule!.attachments).toHaveLength(9);
  });

  it('keeps the mark of a message Relay sent by itself for project messages, and drops one it cannot read', () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    const sent = (id: string, taskWake: ChatMessage['taskWake']): ChatMessage => ({
      id,
      author: { kind: 'user' },
      createdAt: 1,
      parts: [{ type: 'text', text: 'Read the project messages' }],
      status: 'done',
      taskWake,
    });
    conv.messages.push(sent('w1', { attempt: 2, of: 3 }), sent('w2', { byUser: true }));
    for (const m of conv.messages.slice(-2)) store.saveMessage(conv.id, m, true);
    const loaded = new Store(reopen()).get(conv.id)!;
    expect(loaded.messages.find((m) => m.id === 'w1')!.taskWake).toEqual({ attempt: 2, of: 3 });
    expect(loaded.messages.find((m) => m.id === 'w2')!.taskWake).toEqual({ byUser: true });
    db.prepare(`UPDATE messages SET task_wake = '{"attempt":0}' WHERE id = 'w1'`).run();
    expect(new Store(reopen()).get(conv.id)!.messages.find((m) => m.id === 'w1')!.taskWake).toBeUndefined();
  });

  it("keeps what an automation's fixed command found for its next try with the automation, gone with it or its command", () => {
    const store = new Store(db);
    const [a, b] = [
      { ...sampleConversation(), id: 'held-a' },
      { ...sampleConversation(), id: 'held-b' },
    ];
    const automation = (command: string, more: Partial<ConversationSchedule> = {}): ConversationSchedule => ({
      text: 'check the inbox',
      repeat: { kind: 'daily', time: '09:00' },
      timeZone: 'UTC',
      lang: 'en',
      enabled: true,
      approvals: 'deny',
      missed: 'skip',
      newChat: false,
      updatedAt: 1,
      command,
      ...more,
    });
    for (const c of [a, b]) {
      store.create(c);
      c.schedule = automation('check');
      store.saveSchedule(c);
    }
    store.holdScheduleEvent(a.id, a.schedule?.id, 'check', { event: 'first', eventSource: 'command' });
    store.holdScheduleEvent(b.id, b.schedule?.id, 'check', { event: 'of b', eventSource: 'command' });
    // A later finding takes the place of the one before: the command found both since its last send.
    store.holdScheduleEvent(a.id, a.schedule?.id, 'check', { event: 'second', eventSource: 'command' });
    // Across a restart, never with the automation the client gets.
    const again = new Store(db);
    expect(again.heldScheduleEvent(a.id, a.schedule?.id, 'check')).toEqual({ event: 'second', eventSource: 'command' });
    expect(JSON.stringify(again.get(a.id)!.schedule)).not.toContain('second');
    // For that command alone, and none held for one the automation does not run.
    expect(store.heldScheduleEvent(a.id, a.schedule?.id, 'other')).toBeUndefined();
    store.holdScheduleEvent(a.id, a.schedule?.id, 'other', { event: 'not its', eventSource: 'command' });
    expect(store.heldScheduleEvent(a.id, a.schedule?.id, 'other')).toBeUndefined();
    // Any other save of the automation keeps it; its message gone, it is gone for that chat only.
    a.schedule = { ...a.schedule!, text: 'check the inbox again', updatedAt: 2 };
    store.saveSchedule(a);
    expect(store.heldScheduleEvent(a.id, a.schedule?.id, 'check')).toBeDefined();
    store.dropScheduleEvent(a.id, a.schedule?.id);
    expect(store.heldScheduleEvent(a.id, a.schedule?.id, 'check')).toBeUndefined();
    expect(store.heldScheduleEvent(b.id, b.schedule?.id, 'check')).toBeDefined();
    // Another command, the command alone, or the command removed from it: gone.
    for (const change of [{ command: 'other' }, { commandOnly: true }, { command: undefined }] as Partial<ConversationSchedule>[]) {
      b.schedule = automation('check');
      store.saveSchedule(b);
      store.holdScheduleEvent(b.id, b.schedule?.id, 'check', { event: 'of b', eventSource: 'command' });
      b.schedule = { ...b.schedule, ...change };
      store.saveSchedule(b);
      b.schedule = automation('check');
      store.saveSchedule(b);
      expect(store.heldScheduleEvent(b.id, b.schedule?.id, 'check')).toBeUndefined();
    }
    // The automation removed, and made again with the same command: nothing of the old one goes; and what a run of the
    // old one's command finds after (it ran as the automation was deleted) is never held for the new one, nor does the
    // old one's message going drop what the new one holds.
    store.holdScheduleEvent(b.id, b.schedule?.id, 'check', { event: 'of b', eventSource: 'command' });
    const old = b.schedule!.id;
    delete b.schedule;
    store.saveSchedule(b);
    b.schedule = automation('check');
    store.saveSchedule(b);
    expect(b.schedule.id).not.toBe(old);
    expect(store.heldScheduleEvent(b.id, b.schedule?.id, 'check')).toBeUndefined();
    store.holdScheduleEvent(b.id, old, 'check', { event: 'found for the old one', eventSource: 'command' });
    expect(store.heldScheduleEvent(b.id, b.schedule?.id, 'check')).toBeUndefined();
    expect(store.heldScheduleEvent(b.id, old, 'check')).toBeUndefined();
    store.holdScheduleEvent(b.id, b.schedule?.id, 'check', { event: 'of the new one', eventSource: 'command' });
    store.dropScheduleEvent(b.id, old);
    expect(store.heldScheduleEvent(b.id, b.schedule?.id, 'check')).toEqual({ event: 'of the new one', eventSource: 'command' });
    // One that runs the command alone neither keeps a finding (one held as it was switched) nor gives back one kept.
    b.schedule = automation('check', { commandOnly: true });
    store.saveSchedule(b);
    store.holdScheduleEvent(b.id, b.schedule?.id, 'check', { event: 'while switched', eventSource: 'command' });
    expect(db.prepare('SELECT held_event FROM schedules WHERE conversation_id = ?').get(b.id)).toEqual({ held_event: null });
    db.prepare('UPDATE schedules SET held_event = ? WHERE conversation_id = ?').run('{"event":"old","eventSource":"command"}', b.id);
    expect(store.heldScheduleEvent(b.id, b.schedule?.id, 'check')).toBeUndefined();
  });

  it("keeps the user's Stop holding a chat, and an automation's own id: kept through its changes, another one's once made again (schema 74)", () => {
    const store = new Store(db);
    const conv = { ...sampleConversation(), id: 'held-and-made' };
    store.create(conv);
    conv.schedule = {
      text: 'handle it',
      repeat: { kind: 'manual' },
      timeZone: 'UTC',
      lang: 'en',
      enabled: true,
      approvals: 'deny',
      missed: 'skip',
      newChat: false,
      updatedAt: 1,
    };
    store.saveSchedule(conv);
    const first = conv.schedule.id!;
    expect(first).toMatch(/^[0-9a-f-]{32,36}$/);
    // Changed: the same automation. Saved from a copy that never had its id (the HTTP API's): the same still.
    conv.schedule = { ...conv.schedule, text: 'handle it better', id: undefined };
    store.saveSchedule(conv);
    expect(conv.schedule.id).toBe(first);
    expect(new Store(reopen()).get(conv.id)!.schedule).toMatchObject({ id: first, text: 'handle it better' });
    // Deleted and made again: another one.
    const again = new Store(db);
    const live = again.get(conv.id)!;
    const made = { ...live.schedule!, id: undefined };
    delete live.schedule;
    again.saveSchedule(live);
    live.schedule = made;
    again.saveSchedule(live);
    expect(live.schedule.id).toEqual(expect.any(String));
    expect(live.schedule.id).not.toBe(first);
    // The Stop's hold, saved and read back; let go, not.
    live.heldByStop = true;
    again.saveHeldByStop(live);
    expect((db.prepare('SELECT held_by_stop AS h FROM conversations WHERE id = ?').get(conv.id) as { h: number }).h).toBe(1);
    expect(new Store(reopen()).get(conv.id)!.heldByStop).toBe(true);
    const held = new Store(db).get(conv.id)!;
    delete held.heldByStop;
    new Store(db).saveHeldByStop(held);
    expect(new Store(reopen()).get(conv.id)!.heldByStop).toBeUndefined();
    // A database from before 74: the automation it had gets an id of its own, kept from then on, and no chat is held.
    db.exec(`${UNDO_SCHEMA_74} PRAGMA user_version = 73;`);
    const upgraded = new Store(reopen());
    const made_id = (db.prepare('SELECT made_id FROM schedules WHERE conversation_id = ?').get(conv.id) as { made_id: string | null })
      .made_id;
    expect(made_id).toMatch(/^[0-9a-f]{32}$/);
    expect(upgraded.get(conv.id)!.schedule!.id).toBe(made_id);
    expect(upgraded.get(conv.id)!.heldByStop).toBeUndefined();
    const changed = upgraded.get(conv.id)!;
    changed.schedule = { ...changed.schedule!, text: 'after the upgrade', id: undefined };
    upgraded.saveSchedule(changed);
    expect(changed.schedule.id).toBe(made_id);
  });

  it('settles the events and webhook calls an automation waits to try again when it is deleted, its timers with them', () => {
    const store = new Store(db);
    const conv = { ...sampleConversation(), id: 'settled-on-delete' };
    store.create(conv);
    conv.schedule = {
      text: 'handle it',
      repeat: { kind: 'daily', time: '09:00' },
      timeZone: 'UTC',
      lang: 'en',
      enabled: true,
      approvals: 'deny',
      missed: 'skip',
      newChat: false,
      updatedAt: 1,
    };
    store.saveSchedule(conv);
    const d = store.durable;
    const waiting = d.recordSignal({ conversationId: conv.id, kind: 'webhook', payload: { event: 'a' }, maxAttempts: 3 }).signal;
    d.failSignal(waiting.id, { reason: 'not started', retryFirstMs: 60_000 });
    const job = d.recordSignal({ conversationId: conv.id, kind: 'job_ended', payload: { jobId: 'j' }, maxAttempts: 1 }).signal;
    const run = d.createRun({ conversationId: conv.id, origin: 'webhook' });
    const delivered = d.recordSignal({ conversationId: conv.id, kind: 'event_trigger', payload: { event: 'b' }, maxAttempts: 3 }).signal;
    d.deliverSignal(delivered.id, run.id);
    expect(d.liveTimers(conv.id).map((t) => t.kind)).toEqual(['signal_retry']);
    delete conv.schedule;
    store.saveSchedule(conv);
    // The one waiting for a retry: settled, what it carried gone, its timer cancelled. A job's end is not the
    // automation's, and one delivered to a run is the run's to settle.
    expect(d.getSignal(waiting.id)).toMatchObject({ status: 'completed', payload: {} });
    expect(d.liveTimers(conv.id)).toEqual([]);
    expect(d.getSignal(job.id)!.status).toBe('pending');
    expect(d.getSignal(delivered.id)!.status).toBe('delivered');
  });

  it('looks up the signals and timers of a run by its index, and mends what unreleased builds of schemas 71 and 72 left', () => {
    const indexes = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as { name: string }[]).map((r) => r.name);
    expect(indexes).toEqual(expect.arrayContaining(['durable_signals_run', 'durable_timers_run']));
    const plan = (sql: string) => JSON.stringify(db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all());
    expect(plan(`SELECT id FROM durable_signals WHERE run_id = 'r' AND status = 'delivered'`)).toContain('durable_signals_run');
    expect(plan(`SELECT id FROM durable_timers WHERE run_id = 'r' AND status = 'pending'`)).toContain('durable_timers_run');
    // A development database an earlier build of 71 and 72 made: no table of session grants, and a signal of a kind
    // no build reads any more.
    const conv = { ...sampleConversation(), id: 'old-build' };
    new Store(db).create(conv);
    db.exec(
      `${UNDO_SCHEMA_74} DROP TABLE cli_session_grants; DROP INDEX durable_signals_run; DROP INDEX durable_timers_run; PRAGMA user_version = 72;`,
    );
    db.prepare(
      `INSERT INTO durable_signals (id, conversation_id, kind, payload, status, attempts, max_attempts, created_at, updated_at)
       VALUES ('old', ?, 'command_event', '{}', 'pending', 0, 1, 1, 1)`,
    ).run(conv.id);
    const after = new Store(reopen());
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'cli_session_grants'").get()).toBeDefined();
    expect(after.durable.getSignal('old')).toBeUndefined();
  });

  it("keeps a schedule's goal, its tracking state and its webhook (never the token), a webhook's body on its message, and a reply's notice", () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    conv.schedule = {
      text: 'check CI',
      repeat: { kind: 'daily', time: '09:00' },
      timeZone: 'UTC',
      lang: 'en',
      enabled: true,
      approvals: 'deny',
      missed: 'skip',
      newChat: false,
      updatedAt: 1,
      nextRunAt: 2,
      goal: 'CI passes',
      tracking: {
        status: 'blocked',
        notes: [{ at: 3, status: 'blocked', text: 'needs a token', agent: 'Alice', chatId: 'c2' }],
      },
    };
    store.saveSchedule(conv);
    store.setHook(conv, 'abc123', 5);
    const msg: ChatMessage = {
      id: 'u1',
      author: { kind: 'user' },
      createdAt: 4,
      parts: [{ type: 'text', text: 'check CI' }],
      status: 'done',
      scheduled: true,
      event: '{"a":1}',
    };
    const reply: ChatMessage = {
      ...agentMsg,
      id: 'r1',
      parts: [
        // What Harness Relay noted about the turn, kept with the reply as well, and what the agent is told of it.
        { type: 'notice', text: 'The MCP server "linear" was left out of this turn' },
        { type: 'notice', text: 'A card was left out', forAgent: 'Your last reply left out a card.' },
        // Its project card, with the language of the turn that wrote it, and where the lines of the run asking it again begin.
        {
          type: 'task',
          groupId: 'g1',
          name: 'Launch',
          actions: [
            { kind: 'purpose', text: 'Ship' },
            { kind: 'purpose', text: 'Ship it' },
          ],
          lang: 'en',
          againFrom: 1,
        },
        // A secrets card Harness Relay asks with itself, for a command the reply proposed.
        { type: 'secrets', id: 's1', folder: '/work', asks: [{ name: 'TOKEN', status: 'waiting' }], byRelay: true },
        { type: 'text', text: 'ok' },
        { type: 'progress', status: 'done', text: 'green' },
        // A schedule it proposed, and what the user did with it.
        {
          type: 'schedule',
          proposal: { text: 'again', repeat: { kind: 'once', at: '2026-12-01T09:00' }, newChat: true },
          status: 'created',
        },
      ],
    };
    conv.messages.push(msg, reply);
    store.saveMessage(conv.id, msg, true);
    store.saveMessage(conv.id, reply, true);

    const loaded = new Store(reopen()).get(conv.id)!;
    expect(loaded.schedule).toEqual({ ...conv.schedule, hook: { createdAt: 5 } });
    expect(JSON.stringify(loaded)).not.toContain('abc123');
    expect(new Store(db).hookHash(conv.id)).toBe('abc123');
    expect(loaded.messages.find((m) => m.id === 'u1')!.event).toBe('{"a":1}');
    expect(loaded.messages.find((m) => m.id === 'r1')!.parts).toEqual(reply.parts);
    // A proposal kept in a shape this server cannot read (an older or newer one's) is one with no message.
    db.prepare('UPDATE message_parts SET data = \'{"proposal":{"repeat":7},"status":"maybe"}\' WHERE type = \'schedule\'').run();
    expect(
      new Store(reopen())
        .get(conv.id)!
        .messages.find((m) => m.id === 'r1')!
        .parts.at(-1),
    ).toEqual({
      type: 'schedule',
      proposal: { text: '', repeat: { kind: 'manual' } },
    });

    // Without a goal, no tracking is kept; without a webhook, no token's hash.
    const again = new Store(db);
    const live = again.get(conv.id)!;
    live.schedule = { ...live.schedule!, goal: undefined };
    delete live.schedule.hook;
    again.saveSchedule(live);
    expect(new Store(reopen()).get(conv.id)!.schedule!.tracking).toBeUndefined();
    expect(new Store(db).hookHash(conv.id)).toBeUndefined();
    // A state that cannot be read is no state.
    db.prepare('UPDATE schedules SET goal = \'g\', tracking = \'{"status":"x"}\'').run();
    expect(new Store(reopen()).get(conv.id)!.schedule).toMatchObject({ goal: 'g' });
    expect(new Store(db).get(conv.id)!.schedule!.tracking).toBeUndefined();
  });

  it('leaves out what cannot be read of the other working directories and repositories', () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    const turn: ChatMessage = { ...agentMsg, changes: [{ root: '/tmp', base: 'a', head: 'b', files: [], isolated: false }] };
    conv.messages.push(turn);
    store.saveMessage(conv.id, turn, true);
    db.exec(`UPDATE conversations SET extra_cwds = '["/docs", 3, "", null]';
             UPDATE messages SET more_changes = '[{"root":"/docs"}, {"root":"/b","base":"c","head":"d","files":[],"isolated":false}]';`);
    const loaded = new Store(reopen()).get(conv.id)!;
    expect(loaded.settings.extraCwds).toEqual(['/docs']);
    expect(loaded.messages[0]!.changes!.map((c) => c.root)).toEqual(['/tmp', '/b']);
    db.exec(`UPDATE conversations SET extra_cwds = 'not json'; UPDATE messages SET more_changes = '{}';`);
    const broken = new Store(reopen()).get(conv.id)!;
    expect(broken.settings).not.toHaveProperty('extraCwds');
    expect(broken.messages[0]!.changes!.map((c) => c.root)).toEqual(['/tmp']);
  });

  it('marks conversations whose team design waits for confirmation, also after a restart', () => {
    const store = new Store(db);
    const conv: Conversation = { ...sampleConversation(), id: 'auto', messages: [] };
    store.create(conv);
    const plan: ChatMessage = {
      id: 'plan',
      author: { kind: 'system' },
      createdAt: 1,
      parts: [],
      status: 'done',
      plan: { status: 'ready', lead: { provider: 'claude' }, source: 'template', name: 'x', agents: [], awaitingConfirmation: true },
    };
    conv.messages.push(plan);
    store.saveMessage(conv.id, plan, true);
    expect(store.list(() => false).find((c) => c.id === 'auto')?.confirmTeam).toBe(true);
    expect(new Store(db).list(() => false).find((c) => c.id === 'auto')?.confirmTeam).toBe(true); // from the database

    delete plan.plan!.awaitingConfirmation;
    plan.plan!.confirmedAt = 2;
    store.saveMessage(conv.id, plan, true);
    expect(store.list(() => false).find((c) => c.id === 'auto')?.confirmTeam).toBeUndefined();
    expect(new Store(db).list(() => false).find((c) => c.id === 'auto')?.confirmTeam).toBeUndefined();
  });

  it('suppresses stale asking flag on idle completed project discovery chats once execution tasks exist', () => {
    const store = new Store(db);
    store.createGroup({ id: 'disc-proj', name: 'Proj' });
    store.setTaskGroup('disc-proj', true, 'Clarify', 1000);
    const disc: Conversation = {
      ...sampleConversation(),
      id: 'disc-1',
      pause: { mode: 'roundtable', askers: ['a1'], rest: [], participants: ['a1'], round: 1, rounds: 1 },
    };
    store.create(disc);
    store.moveToGroup('disc-1', 'disc-proj');
    store.setTaskRole('disc-1', 'discovery');
    store.saveMeta(disc);
    // Before any execution tasks exist, discovery still reports asking: true.
    expect(store.list(() => false).find((c) => c.id === 'disc-1')?.asking).toBe(true);
    expect(new Store(db).list(() => false).find((c) => c.id === 'disc-1')?.asking).toBe(true);

    // Once an execution task exists in the project, an idle discovery chat no longer reports stale asking, blocked, or handedBack.
    const execTask: Conversation = {
      ...sampleConversation(),
      id: 'exec-1',
    };
    store.create(execTask);
    store.moveToGroup('exec-1', 'disc-proj');
    expect(store.list(() => false).find((c) => c.id === 'disc-1')?.asking).toBeUndefined();
    expect(new Store(db).list(() => false).find((c) => c.id === 'disc-1')?.asking).toBeUndefined();

    // Also suppress stale handedBack / blocked once completed, but preserve them while a brief synthesis draft is still active.
    const blkMsg: ChatMessage = {
      id: 'blk-1',
      author: { kind: 'agent', agentId: 'a1' },
      parts: [{ type: 'progress', status: 'blocked', text: 'Wait' }],
      status: 'done',
      createdAt: 2,
    };
    const hbMsg: ChatMessage = {
      id: 'hb-1',
      author: { kind: 'system' },
      parts: [{ type: 'text', text: 'Handed back', handBack: 'budget' }],
      status: 'done',
      createdAt: 3,
    };
    disc.messages.push(blkMsg, hbMsg);
    store.saveMessage('disc-1', blkMsg, true);
    store.saveMessage('disc-1', hbMsg, true);
    for (const s of [store, new Store(db)]) {
      const summary = s.list(() => false).find((c) => c.id === 'disc-1')!;
      expect(summary.asking).toBeUndefined();
      expect(summary.handedBack).toBeUndefined();
      expect(summary.blocked).toBeUndefined();
    }
    store.setBriefSynthesis('disc-1', {
      version: 'v1',
      groupId: 'disc-proj',
      conversationId: 'disc-1',
      state: 'ready',
      at: 4,
      draft: { goal: 'G', brief: 'B', summary: 'S' },
    });
    expect(store.list(() => false).find((c) => c.id === 'disc-1')).toMatchObject({
      asking: true,
      handedBack: true,
      blocked: true,
    });
    store.setBriefSynthesis('disc-1', null);

    // If the discovery chat is still running or waiting, asking remains visible.
    expect(store.list((id) => id === 'disc-1').find((c) => c.id === 'disc-1')?.asking).toBe(true);
    expect(
      store
        .list(
          () => false,
          (id) => id === 'disc-1',
        )
        .find((c) => c.id === 'disc-1')?.asking,
    ).toBe(true);
  });

  it("keeps each member's own limit, only the one its CLI has, in conversations and templates", () => {
    const store = new Store(db);
    const conv: Conversation = {
      ...sampleConversation(),
      id: 'limits',
      agents: [
        { id: 'c', name: 'Coder', provider: 'claude', role: '', limits: { usd: 2.5 } },
        { id: 'g', name: 'Goose', provider: 'goose', role: '', limits: { steps: 40 } },
        // Another CLI's limit, or one out of bounds: not kept.
        { id: 'x', name: 'Codex', provider: 'codex', role: '', limits: { usd: 3 } },
        { id: 'p', name: 'Pilot', provider: 'copilot', role: '', limits: { aiCredits: 5 } },
      ],
    };
    store.create(conv);
    const loaded = new Store(reopen()).get('limits')!;
    expect(loaded.agents.map((a) => a.limits)).toEqual([{ usd: 2.5 }, { steps: 40 }, undefined, undefined]);
    new Store(db).savePreset({
      id: 'user-limits',
      name: 'Capped',
      agents: conv.agents,
      settings: { mode: 'roundtable', rounds: 1, maxHops: 6, permission: 'read-only' },
    });
    const preset = new Store(reopen()).listPresets().find((p) => p.id === 'user-limits')!;
    expect(preset.agents.map((a) => a.limits)).toEqual([{ usd: 2.5 }, { steps: 40 }, undefined, undefined]);
  });

  it('saves user presets after the built-in ones', () => {
    const store = new Store(db);
    const preset: TeamPreset = {
      id: 'user-1',
      name: '我的團隊',
      agents: sampleConversation().agents,
      settings: { mode: 'roundtable', rounds: 2, maxHops: 6, permission: 'read-only' },
    };
    store.savePreset(preset);
    const loaded = new Store(reopen()).listPresets();
    expect(loaded.at(-1)).toEqual(preset);
    expect(loaded.slice(0, -1).every((p) => p.builtin)).toBe(true);
    new Store(db).deletePreset('user-1');
    expect(new Store(db).listPresets().some((p) => p.id === 'user-1')).toBe(false);
  });
});

describe('the data folder lock', () => {
  it('lets one server at a time hold a data folder, and frees it when that server ends, also when it is killed', async () => {
    const data = join(dir, 'data');
    const first = lockDataDir(data);
    expect(first).toBeDefined();
    // Another server (the same process stands in) is refused while the first holds it.
    expect(lockDataDir(data)).toBeUndefined();
    first!.close();
    const again = lockDataDir(data);
    expect(again).toBeDefined();
    again!.close();
    // No journal or other file beside it.
    expect(existsSync(`${dataLockFile(data)}-journal`)).toBe(false);

    // Another process holds it, then is killed: nothing stale is left.
    const script = `
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(process.argv[1]);
      db.exec('PRAGMA busy_timeout = 0; PRAGMA journal_mode = MEMORY; BEGIN EXCLUSIVE;');
      process.stdout.write('held\\n');
      setInterval(() => {}, 1000);
    `;
    const child = spawn(process.execPath, ['--no-warnings', '-e', script, dataLockFile(data)], { stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise<void>((resolve, reject) => {
      child.stdout!.on('data', (d: Buffer) => d.toString().includes('held') && resolve());
      child.on('exit', () => reject(new Error('the holder exited')));
    });
    expect(lockDataDir(data)).toBeUndefined();
    const exited = new Promise((r) => child.once('exit', r));
    child.kill('SIGKILL');
    await exited;
    const after = lockDataDir(data);
    expect(after).toBeDefined();
    after!.close();
  });

  it('keeps the data folder held when nothing refers to the handle any more, after garbage collection', async () => {
    const data = join(dir, 'data-gc');
    // As index.ts does: the handle is not kept. Then everything collectable is collected.
    const script = `
      const { lockDataDir } = await import(${JSON.stringify(pathToFileURL(join(process.cwd(), 'src/server/db.ts')).href)});
      if (!lockDataDir(process.argv[1])) process.exit(3);
      for (let i = 0; i < 5; i++) { globalThis.gc(); await new Promise((r) => setTimeout(r, 20)); }
      process.stdout.write('collected\\n');
      setInterval(() => {}, 1000);
    `;
    const child = spawn(process.execPath, ['--expose-gc', '--no-warnings', '--import', 'tsx', '--input-type=module', '-e', script, data], {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const exited = new Promise((r) => child.once('exit', r));
    try {
      await new Promise<void>((resolve, reject) => {
        child.stdout!.on('data', (d: Buffer) => d.toString().includes('collected') && resolve());
        child.on('exit', (code) => reject(new Error(`the holder exited (${code})`)));
      });
      expect(lockDataDir(data)).toBeUndefined();
    } finally {
      // Until the holder has exited, Windows keeps its lock file open, and the folder cannot be
      // removed after the test.
      child.kill('SIGKILL');
      await exited;
    }
  });
});

describe('Store session grants', () => {
  it("keeps what each CLI's session was made with across a restart, the newest of each CLI only", () => {
    const store = new Store(db);
    const muse = store.sessionGrants('muse', 3);
    expect(muse.get('s-1')).toBeUndefined();
    muse.set('s-1', 'g-edit');
    store.sessionGrants('other', 3).set('s-1', 'g-other');
    expect(muse.get('s-1')).toBe('g-edit');
    // Made again under another grant: the newest is kept.
    muse.set('s-1', 'g-read');
    expect(muse.get('s-1')).toBe('g-read');
    // A new server reads what the last one kept.
    const reopened = new Store(reopen());
    const after = reopened.sessionGrants('muse', 3);
    expect(after.get('s-1')).toBe('g-read');
    // Past the limit, the oldest of the CLI go, never another CLI's.
    for (const id of ['s-2', 's-3', 's-4']) after.set(id, `g-${id}`);
    expect(['s-1', 's-2', 's-3', 's-4'].map((id) => after.get(id))).toEqual([undefined, 'g-s-2', 'g-s-3', 'g-s-4']);
    expect(reopened.sessionGrants('other', 3).get('s-1')).toBe('g-other');
  });
});

describe('Store groups', () => {
  it('removes stale project files at restart and keeps later readers outside earlier sandbox grants', () => {
    const root = projectInputsRoot(dir);
    prepareProjectInputs(root);
    const rules = (denied?: string[]) => protectedReads({ dataDir: dir, platform: 'linux', projectInputDenials: denied });
    const denies = (rules: string[], path: string) => rules.some((rule) => path === rule || path.startsWith(rule + sep));
    const ordinary = rules();
    const first = new ProjectInputReaders(root, new Store(db).nextProjectInputGeneration()).next();
    const boundary = statSync(first.denied[0]).ino;
    const firstRules = rules(first.denied);
    const stale = join(first.files, 'brief.txt');
    writeFileSync(stale, 'draft');
    expect(denies(firstRules, stale)).toBe(false);

    const store = new Store(reopen());
    prepareProjectInputs(root);
    expect(existsSync(stale)).toBe(false);
    expect(statSync(first.denied[0]).ino).toBe(boundary);
    const second = new ProjectInputReaders(root, store.nextProjectInputGeneration()).next();
    const secondRules = rules(second.denied);
    expect(denies(ordinary, second.files)).toBe(true);
    expect(denies(firstRules, second.files)).toBe(true);
    expect(denies(secondRules, first.files)).toBe(true);
    expect(denies(secondRules, second.files)).toBe(false);
  });

  it('keeps groups in the order they were made, and moves the conversations of a deleted group to Other', () => {
    const store = new Store(db);
    store.createGroup({ id: 'g1', name: '前端' });
    store.createGroup({ id: 'g2', name: 'Docs' });
    store.create({ ...sampleConversation(), id: 'c1' });
    store.create({ ...sampleConversation(), id: 'c2' });
    store.moveToGroup('c1', 'g1');
    store.moveToGroup('c2', 'g2');
    store.renameGroup('g2', 'Writing');

    const again = new Store(reopen());
    expect(again.listGroups()).toEqual([
      { id: 'g1', name: '前端' },
      { id: 'g2', name: 'Writing' },
    ]);
    const groupOf = (s: Store) => Object.fromEntries(s.list(() => false).map((c) => [c.id, c.groupId]));
    expect(groupOf(again)).toEqual({ c1: 'g1', c2: 'g2' });
    expect(again.groupOf('c1')).toBe('g1');

    again.deleteGroup('g1');
    expect(again.listGroups().map((g) => g.id)).toEqual(['g2']);
    expect(groupOf(again)).toEqual({ c1: undefined, c2: 'g2' });
    expect(again.groupOf('c1')).toBeNull(); // Other
    expect(again.groupOf('missing')).toBeNull();
    expect(again.isSorted('c1')).toBe(true); // the user sorted it: it is not sorted automatically again
  });

  it('pins a conversation and unpins it, keeping when it was pinned and its activity', () => {
    const store = new Store(db);
    store.create({ ...sampleConversation(), id: 'c1' });
    store.create({ ...sampleConversation(), id: 'c2' });
    const pinned = (s: Store) => Object.fromEntries(s.list(() => false).map((c) => [c.id, c.pinnedAt]));
    expect(pinned(store)).toEqual({ c1: undefined, c2: undefined });

    expect(store.setPinned('c1', true, 5000)).toBe(true);
    // Pinned again: it keeps its place among the pinned ones.
    expect(store.setPinned('c1', true, 9000)).toBe(true);
    expect(pinned(store)).toEqual({ c1: 5000, c2: undefined });
    // Not activity: the conversation keeps its updatedAt, also once saved again and reopened.
    expect(store.list(() => false).find((c) => c.id === 'c1')!.updatedAt).toBe(2000);
    store.saveMeta({ ...store.get('c1')!, title: 'Renamed' });
    const again = new Store(reopen());
    expect(pinned(again)).toEqual({ c1: 5000, c2: undefined });
    expect(again.list(() => false).find((c) => c.id === 'c1')!.updatedAt).toBe(2000);

    expect(again.setPinned('c1', false)).toBe(true);
    expect(again.setPinned('c1', false)).toBe(true);
    expect(pinned(again)).toEqual({ c1: undefined, c2: undefined });
    expect(again.setPinned('missing', true)).toBe(false);
    again.delete('c2');
    expect(again.setPinned('c2', true)).toBe(false);
  });

  it('pins and unpins groups and projects alongside conversations and reorders all pinned items', () => {
    const store = new Store(db);
    store.createGroup({ id: 'p1', name: 'Launch' });
    store.setTaskGroup('p1', true, 'Ship v1', 100);
    store.createGroup({ id: 'g1', name: 'Design' });
    store.createGroup({ id: 'g2', name: 'Unpinned Group' });
    store.create({ ...sampleConversation(), id: 'c1' });
    store.create({ ...sampleConversation(), id: 'c2' });

    expect(store.setPinned('c1', true, 1000)).toBe(true);
    expect(store.setGroupPinned('g1', true, 2000)).toBe(true);
    expect(store.setGroupPinned('p1', true, 3000)).toBe(true);
    // Re-pinning an already-pinned group/project is a no-op (preserves pinnedAt & pinPosition).
    expect(store.setGroupPinned('g1', true, 9999)).toBe(true);
    expect(store.setGroupPinned('missing', true, 9999)).toBe(false);

    const pinnedOrder = (s: Store) => {
      const items = [
        ...s
          .list(() => false)
          .filter((c) => c.pinnedAt !== undefined)
          .map((c) => ({ key: `conversation:${c.id}`, pinnedAt: c.pinnedAt!, pinPosition: c.pinPosition! })),
        ...s
          .listGroups()
          .filter((g) => g.pinnedAt !== undefined)
          .map((g) => ({ key: `group:${g.id}`, pinnedAt: g.pinnedAt!, pinPosition: g.pinPosition! })),
      ];
      return items.sort((a, b) => a.pinPosition - b.pinPosition).map((x) => x.key);
    };

    // Most recently pinned first across conversations, groups, and projects.
    expect(pinnedOrder(store)).toEqual(['group:p1', 'group:g1', 'conversation:c1']);
    expect(store.getGroup('g1')?.pinnedAt).toBe(2000);

    // Reorder mixed pinned items; unpinned items in the payload are strictly ignored (never pinned).
    store.reorderPinned([
      { kind: 'conversation', id: 'c1' },
      { kind: 'group', id: 'g2' }, // unpinned — must be ignored!
      { kind: 'group', id: 'p1' },
      { kind: 'conversation', id: 'c2' }, // unpinned — must be ignored!
      { kind: 'group', id: 'g1' },
    ]);
    const reopened = new Store(reopen());
    expect(pinnedOrder(reopened)).toEqual(['conversation:c1', 'group:p1', 'group:g1']);
    expect(reopened.getGroup('g2')?.pinnedAt).toBeUndefined();
    expect(reopened.list(() => false).find((c) => c.id === 'c2')?.pinnedAt).toBeUndefined();

    // Turning a pinned project into a plain group keeps its pin intact.
    reopened.setTaskGroup('p1', false);
    expect(reopened.getGroup('p1')?.pinnedAt).toBe(3000);
    expect(pinnedOrder(reopened)).toEqual(['conversation:c1', 'group:p1', 'group:g1']);

    // Unpinning removes it from Pinned while keeping the group.
    expect(reopened.setGroupPinned('g1', false)).toBe(true);
    expect(reopened.getGroup('g1')?.pinnedAt).toBeUndefined();
    expect(reopened.getGroup('g1')?.pinPosition).toBeUndefined();
    expect(pinnedOrder(reopened)).toEqual(['conversation:c1', 'group:p1']);
  });

  it('reorders projects independently of plain groups and keeps new projects at the top', () => {
    const store = new Store(db);
    store.createGroup({ id: 'g1', name: 'Alpha' });
    store.createGroup({ id: 'g2', name: 'Beta' });
    store.createGroup({ id: 'g3', name: 'Gamma' });
    store.createGroup({ id: 'p1', name: 'Proj 1' });
    store.setTaskGroup('p1', true, 'Goal 1', 100);
    store.createGroup({ id: 'p2', name: 'Proj 2' });
    store.setTaskGroup('p2', true, 'Goal 2', 200);
    store.createGroup({ id: 'p3', name: 'Proj 3' });
    store.setTaskGroup('p3', true, 'Goal 3', 300);

    const projectIds = (s: Store) =>
      s
        .listGroups()
        .filter((g) => g.task)
        .map((g) => g.id);
    const groupIds = (s: Store) =>
      s
        .listGroups()
        .filter((g) => !g.task)
        .map((g) => g.id);

    // Default: projects newest first, plain groups in creation order.
    expect(projectIds(store)).toEqual(['p3', 'p2', 'p1']);
    expect(groupIds(store)).toEqual(['g1', 'g2', 'g3']);

    // Reordering projects ignores plain group ids; reordering plain groups ignores project ids.
    store.reorderGroups('project', ['p1', 'g1', 'p3', 'p2']);
    store.reorderGroups('group', ['g3', 'p1', 'g1', 'g2']);

    const again = new Store(reopen());
    expect(projectIds(again)).toEqual(['p1', 'p3', 'p2']);
    expect(groupIds(again)).toEqual(['g3', 'g1', 'g2']);

    // A brand-new project still goes to the top of Projects without scrambling the rest.
    again.createGroup({ id: 'p4', name: 'Proj 4' });
    again.setTaskGroup('p4', true, 'Goal 4', 400);
    expect(projectIds(again)).toEqual(['p4', 'p1', 'p3', 'p2']);
  });

  it('reorders conversations within Chats, groups, and projects without crossing group boundaries or altering updatedAt', () => {
    const store = new Store(db);
    store.createGroup({ id: 'g1', name: 'Work' });
    store.createGroup({ id: 'p1', name: 'Launch' });
    store.setTaskGroup('p1', true, 'Ship', 100);

    for (const [id, updatedAt] of [
      ['c1', 1000],
      ['c2', 2000],
      ['c3', 3000],
      ['g_a', 1000],
      ['g_b', 2000],
      ['p_a', 1000],
      ['p_b', 2000],
    ] as const) {
      store.create({ ...sampleConversation(), id, updatedAt });
    }
    store.moveToGroup('g_a', 'g1');
    store.moveToGroup('g_b', 'g1');
    store.moveToGroup('p_a', 'p1');
    store.moveToGroup('p_b', 'p1');

    // Reorder Chats: cross-group ids ('g_a', 'p_a') must be ignored and never move groups.
    store.reorderConversations(null, ['c1', 'g_a', 'c3', 'c2']);
    // Reorder inside group and inside project.
    store.reorderConversations('g1', ['g_a', 'g_b']);
    store.reorderConversations('p1', ['p_a', 'p_b']);

    const again = new Store(reopen());
    const byId = new Map(again.list(() => false).map((c) => [c.id, c]));
    expect([byId.get('c1')?.sortOrder, byId.get('c3')?.sortOrder, byId.get('c2')?.sortOrder]).toEqual([0, 1, 2]);
    expect([byId.get('g_a')?.sortOrder, byId.get('g_b')?.sortOrder]).toEqual([0, 1]);
    expect([byId.get('p_a')?.sortOrder, byId.get('p_b')?.sortOrder]).toEqual([0, 1]);
    // Group membership & updatedAt untouched!
    expect(byId.get('g_a')?.groupId).toBe('g1');
    expect(byId.get('p_a')?.groupId).toBe('p1');
    expect(byId.get('c1')?.updatedAt).toBe(1000);

    // Moving a conversation to another group resets its sortOrder so it lands cleanly at the top.
    again.moveToGroup('g_b', null);
    const afterMove = new Map(again.list(() => false).map((c) => [c.id, c]));
    expect(afterMove.get('g_b')?.groupId).toBeUndefined();
    expect(afterMove.get('g_b')?.sortOrder).toBeUndefined();

    // Deleting a group clears sortOrder on conversations returning to Chats.
    again.deleteGroup('g1');
    const afterDelete = new Map(again.list(() => false).map((c) => [c.id, c]));
    expect(afterDelete.get('g_a')?.groupId).toBeUndefined();
    expect(afterDelete.get('g_a')?.sortOrder).toBeUndefined();
  });

  it('preserves pinned order when deleting a pinned group or converting between project and plain group without position collision', () => {
    const store = new Store(db);
    store.createGroup({ id: 'p_early', name: 'EarlyProj' });
    store.setTaskGroup('p_early', true, 'Early goal', 100);
    store.createGroup({ id: 'g_a', name: 'GroupA' });
    store.createGroup({ id: 'g_b', name: 'GroupB' });
    store.create({ ...sampleConversation(), id: 'c_pin', updatedAt: 100 });

    // Reorder plain groups so g_b is #0 and g_a is #1.
    store.reorderGroups('group', ['g_b', 'g_a']);
    // Pin c_pin, g_a, p_early and give explicit order [g_a, p_early, c_pin].
    store.setPinned('c_pin', true, 100);
    store.setGroupPinned('g_a', true, 200);
    store.setGroupPinned('p_early', true, 300);
    store.reorderPinned([
      { kind: 'group', id: 'g_a' },
      { kind: 'group', id: 'p_early' },
      { kind: 'conversation', id: 'c_pin' },
    ]);

    // Convert pinned plain group g_a into a project: keeps its pin and pinPosition.
    store.setTaskGroup('g_a', true, 'Promoted goal', 400);
    const promoted = store.getGroup('g_a')!;
    expect(promoted.task).toBeDefined();
    expect(promoted.pinnedAt).toBe(200);
    expect(promoted.pinPosition).toBe(0);

    // Convert early project p_early back to plain group: must NOT collide with reordered g_b (position 0).
    store.setTaskGroup('p_early', false);
    const plainAfterRevert = store.listGroups().filter((g) => !g.task);
    expect(plainAfterRevert.map((g) => g.id)).toEqual(['g_b', 'p_early']);
    // Still pinned in its existing slot (1).
    expect(store.getGroup('p_early')?.pinPosition).toBe(1);

    // Delete pinned group p_early: remaining pinned items keep their relative order (g_a before c_pin).
    store.deleteGroup('p_early');
    const remGroups = store.listGroups();
    const remConvs = store.list(() => false);
    expect(remGroups.find((g) => g.id === 'p_early')).toBeUndefined();
    expect(remGroups.find((g) => g.id === 'g_a')?.pinPosition).toBeLessThan(remConvs.find((c) => c.id === 'c_pin')!.pinPosition!);
  });

  it('preserves branched family sortOrder on placeBranch and parent delete, and resets sortOrder on auto-sort into a group', () => {
    const store = new Store(db);
    store.createGroup({ id: 'g_dest', name: 'Dest' });
    store.create({ ...sampleConversation(), id: 'c_top', updatedAt: 3000 });
    store.create({ ...sampleConversation(), id: 'c_parent', updatedAt: 2000 });
    store.create({ ...sampleConversation(), id: 'c_auto', updatedAt: 1000 });

    // Manually order Chats: c_parent first (0), c_auto second (1), c_top third (2).
    store.reorderConversations(null, ['c_parent', 'c_auto', 'c_top']);

    // Branch off c_parent -> c_child inherits family sortOrder (0).
    store.create({
      ...sampleConversation(),
      id: 'c_child',
      updatedAt: 500,
      branch: { fromId: 'c_parent', fromTitle: 'Parent', afterId: 'm1' },
    });
    store.placeBranch('c_child', 'c_parent', false);
    expect(store.list(() => false).find((c) => c.id === 'c_child')?.sortOrder).toBe(0);

    // Delete c_parent -> c_child survives with sortOrder 0 intact.
    store.delete('c_parent');
    const afterDel = new Map(store.list(() => false).map((c) => [c.id, c]));
    expect(afterDel.get('c_child')?.sortOrder).toBe(0);
    expect(afterDel.get('c_top')?.sortOrder).toBe(2);

    // Auto-sorting c_auto from Chats into g_dest clears its stale Chats sortOrder.
    expect(store.sortIntoGroup('c_auto', 'g_dest')).toBe(true);
    const afterAuto = new Map(store.list(() => false).map((c) => [c.id, c]));
    expect(afterAuto.get('c_auto')?.groupId).toBe('g_dest');
    expect(afterAuto.get('c_auto')?.sortOrder).toBeUndefined();
  });

  it('sorts a conversation automatically only once, never over the user, and never into a deleted group', () => {
    const store = new Store(db);
    store.createGroup({ id: 'g1', name: 'Backend' });
    store.createGroup({ id: 'g2', name: 'Ops' });
    for (const id of ['auto', 'user', 'none', 'gone']) store.create({ ...sampleConversation(), id });
    expect(store.isSorted('auto')).toBe(false);

    expect(store.sortIntoGroup('auto', 'g1')).toBe(true);
    expect(store.sortIntoGroup('auto', 'g2')).toBe(false); // once
    store.moveToGroup('user', 'g2');
    expect(store.sortIntoGroup('user', 'g1')).toBe(false); // the user moved it first
    expect(store.sortIntoGroup('none', null)).toBe(true); // stays in Other, but it is sorted
    expect(store.isSorted('none')).toBe(true);
    store.deleteGroup('g2');
    expect(store.sortIntoGroup('gone', 'g2')).toBe(false);
    expect(store.isSorted('gone')).toBe(false);

    const list = Object.fromEntries(store.list(() => false).map((c) => [c.id, c.groupId]));
    expect(list).toEqual({ auto: 'g1', user: undefined, none: undefined, gone: undefined });
    expect(store.groupTitles('g1', 5)).toEqual(['測試對話']);
  });

  /** A conversation made at `createdAt`, branched from `fromId`. */
  const member = (id: string, createdAt: number, fromId?: string): Conversation => ({
    ...sampleConversation(),
    id,
    title: id,
    createdAt,
    updatedAt: createdAt,
    ...(fromId ? { branch: { fromId, fromTitle: `${fromId} then`, afterId: 'm1' } } : {}),
  });
  const groupsOf = (s: Store) => Object.fromEntries(s.list(() => false).map((c) => [c.id, c.groupId]));

  it('lists where each conversation was branched from, and when it was made', () => {
    const store = new Store(db);
    store.create(member('root', 1));
    store.create(member('b1', 2, 'root'));
    // No longer a branch (a retry took back every copied message): what is in memory counts.
    store.get('b1')!.branch = undefined;
    expect(store.list(() => false).find((c) => c.id === 'b1')!.branchFrom).toBeUndefined();
    const list = Object.fromEntries(new Store(reopen()).list(() => false).map((c) => [c.id, c]));
    expect(list.b1).toMatchObject({ createdAt: 2, branchFrom: { id: 'root', title: 'root then' } });
    expect(list.root!.createdAt).toBe(1);
    expect(list.root!.branchFrom).toBeUndefined();
  });

  it('moves a family of branched conversations between groups as one, also once the one at its top is deleted', () => {
    const store = new Store(db);
    store.createGroup({ id: 'g1', name: 'Research' });
    store.createGroup({ id: 'g2', name: 'Writing' });
    store.create(member('root', 1));
    store.create(member('b1', 2, 'root'));
    store.create(member('b2', 3, 'b1'));
    store.create(member('alone', 4));
    expect(store.family('b1')).toEqual(['root', 'b1', 'b2']);
    expect(store.family('alone')).toEqual(['alone']);

    // Any of them moves all of them.
    store.moveToGroup('b2', 'g1');
    expect(groupsOf(store)).toEqual({ root: 'g1', b1: 'g1', b2: 'g1', alone: undefined });
    expect(store.isSorted('root')).toBe(true);

    // A new branch goes into its family's group: the oldest conversation's.
    db.prepare("UPDATE conversations SET group_id = 'g2' WHERE id = 'b1'").run(); // made apart before families moved as one
    store.create(member('b3', 5, 'b1'));
    store.placeBranch('b3');
    expect(store.groupOf('b3')).toBe('g1');
    expect(store.familyGroupOf('b1')).toBe('g1');
    expect(store.isSorted('b3')).toBe(true);

    // The top is deleted: what was branched from it stays one family.
    store.create(member('b4', 6, 'root'));
    store.delete('root');
    expect(store.family('b4')).toEqual(['b1', 'b2', 'b3', 'b4']);
    store.moveToGroup('b4', 'g2');
    expect(groupsOf(store)).toEqual({ b1: 'g2', b2: 'g2', b3: 'g2', b4: 'g2', alone: undefined });
    store.moveToGroup('b2', null);
    expect(groupsOf(new Store(reopen()))).toEqual({ b1: undefined, b2: undefined, b3: undefined, b4: undefined, alone: undefined });
  });

  it('keeps a family together when a conversation in the middle of it is deleted', () => {
    const store = new Store(db);
    store.createGroup({ id: 'g1', name: 'Research' });
    store.create(member('A', 1));
    store.create(member('B', 2, 'A'));
    store.create(member('C', 3, 'B'));
    store.create(member('D', 4, 'B'));
    store.create(member('E', 5, 'C'));
    store.get('C'); // one in memory, one only in the database
    store.delete('B');
    // Where B came from is kept below it (with the title B was branched from A with).
    expect(store.get('C')!.branch).toEqual({ fromId: 'B', fromTitle: 'B then', afterId: 'm1', via: [{ id: 'A', title: 'A then' }] });
    expect(new Store(reopen()).get('D')!.branch?.via).toEqual([{ id: 'A', title: 'A then' }]);
    const again = new Store(db);
    expect(again.get('E')!.branch?.via).toBeUndefined(); // C, which it came from, is still there
    expect(again.family('E')).toEqual(['A', 'C', 'D', 'E']);
    again.moveToGroup('A', 'g1');
    expect(groupsOf(again)).toEqual({ A: 'g1', C: 'g1', D: 'g1', E: 'g1' });
    expect(again.list(() => false).find((c) => c.id === 'C')!.branchFrom).toEqual({
      id: 'B',
      title: 'B then',
      via: [{ id: 'A', title: 'A then' }],
    });

    // The top goes too: its title then is kept, and the rest stays one family.
    again.delete('A');
    expect(again.get('C')!.branch?.via).toEqual([{ id: 'A', title: 'A' }]);
    expect(again.family('D')).toEqual(['C', 'D', 'E']);
    // A leaf goes: nothing else changes.
    again.delete('E');
    expect(again.get('C')!.branch?.via).toEqual([{ id: 'A', title: 'A' }]);
    // An unreadable chain is left out.
    db.prepare('UPDATE conversations SET branch = ? WHERE id = ?').run('{"fromId":"B","afterId":"m1","via":[7,{"id":"A"}]}', 'D');
    expect(new Store(reopen()).get('D')!.branch).toEqual({ fromId: 'B', fromTitle: '', afterId: 'm1' });
  });

  it("keeps where a branch's earlier copied messages were written, also once that conversation is deleted", () => {
    const store = new Store(db);
    store.create(member('Z', 1));
    store.create(member('A', 2, 'Z'));
    store.create(member('B', 3, 'A'));
    const earlier = [
      { fromId: 'A', fromTitle: 'A then', afterId: 'm1' },
      { fromId: 'Z', fromTitle: 'Z then', afterId: 'm0' },
    ];
    store.create({ ...member('C', 4, 'B'), branch: { fromId: 'B', fromTitle: 'B then', afterId: 'm2', earlier } });
    store.get('B'); // one in memory, one only in the database
    store.get('B')!.title = 'B now';
    expect([store.titleOf('B'), store.titleOf('A'), store.titleOf('nope')]).toEqual(['B now', 'A', undefined]);
    // Only where the last copied messages were written places it in the sidebar.
    expect(store.list(() => false).find((c) => c.id === 'C')!.branchFrom).toEqual({ id: 'B', title: 'B then' });

    // A is deleted: the part it wrote learns where A came from; the others stay.
    store.delete('A');
    const after = {
      fromId: 'B',
      fromTitle: 'B then',
      afterId: 'm2',
      earlier: [{ ...earlier[0], via: [{ id: 'Z', title: 'Z then' }] }, earlier[1]],
    };
    expect(store.get('C')!.branch).toEqual(after);
    expect(store.get('B')!.branch?.via).toEqual([{ id: 'Z', title: 'Z then' }]);
    // A deleted conversation's title is the one the sidebar shows for it: its title when the newest
    // conversation branched from it was made, or once one further up is deleted too, its title then.
    expect(store.titleOf('A')).toBe('A then');
    store.get('Z')!.title = 'Z at the end';
    store.delete('Z');
    expect(store.titleOf('Z')).toBe('Z at the end');
    expect(new Store(reopen()).get('C')!.branch).toEqual({
      ...after,
      earlier: [{ ...earlier[0], via: [{ id: 'Z', title: 'Z at the end' }] }, earlier[1]],
    });

    // Unreadable parts are left out.
    db.prepare('UPDATE conversations SET branch = ? WHERE id = ?').run(
      '{"fromId":"B","afterId":"m2","earlier":[{"fromId":"Z"},7,{"fromId":"Z","fromTitle":"Z","afterId":"m0"}]}',
      'C',
    );
    expect(new Store(reopen()).get('C')!.branch).toEqual({
      fromId: 'B',
      fromTitle: '',
      afterId: 'm2',
      earlier: [{ fromId: 'Z', fromTitle: 'Z', afterId: 'm0' }],
    });
  });

  it('takes a branch made while its conversation was being sorted along into the group it is sorted into', () => {
    const store = new Store(db);
    store.createGroup({ id: 'g1', name: 'Backend' });
    store.create(member('root', 1));
    store.create(member('b1', 2, 'root'));
    store.placeBranch('b1');
    expect(store.sortIntoGroup('root', 'g1')).toBe(true);
    expect(groupsOf(store)).toEqual({ root: 'g1', b1: 'g1' });
    // The lead agent sorted the one it was asked about; the branch stays the user's choice.
    expect(store.isSorted('b1')).toBe(true);
    expect(store.sortIntoGroup('b1', null)).toBe(false);
  });

  it('lists one conversation for each family, its oldest, the most recently used family first', () => {
    const store = new Store(db);
    store.createGroup({ id: 'g1', name: 'Research' });
    store.create(member('root', 1));
    store.create({ ...member('b1', 2, 'root'), updatedAt: 50 });
    store.create(member('alone', 10));
    store.moveToGroup('root', 'g1');
    // What is in memory counts: the title as it is now.
    store.get('alone')!.title = 'Renamed';
    expect(store.familyHeads(10)).toEqual([
      { id: 'root', title: 'root', groupId: 'g1' },
      { id: 'alone', title: 'Renamed', groupId: null },
    ]);
    expect(store.familyHeads(1).map((h) => h.id)).toEqual(['root']);
  });

  it('makes, renames and moves in one go, each family as one and as the user’s choice', () => {
    const store = new Store(db);
    store.createGroup({ id: 'g1', name: 'Research' });
    store.create(member('root', 1));
    store.create(member('b1', 2, 'root'));
    store.create(member('alone', 3));
    store.reorganize({
      create: [{ id: 'g2', name: 'Writing' }],
      rename: [{ id: 'g1', name: 'Reading' }],
      move: [
        { convId: 'b1', to: 'g2' },
        { convId: 'alone', to: 'g1' },
      ],
    });
    expect(store.listGroups()).toEqual([
      { id: 'g1', name: 'Reading' },
      { id: 'g2', name: 'Writing' },
    ]);
    expect(groupsOf(store)).toEqual({ root: 'g2', b1: 'g2', alone: 'g1' });
    expect(store.isSorted('root')).toBe(true);
  });
});

describe('Store shares', () => {
  const share = (id: string, createdAt: number) => ({
    id,
    conversationId: 'c1',
    title: 'Plan',
    url: `https://share.harnessrelay.app/me/${id}`,
    gistUrl: `https://gist.github.com/me/${id}`,
    createdAt,
  });

  it('keeps shares, the newest first, with the reply they end with', () => {
    const store = new Store(db);
    store.create({ ...sampleConversation(), id: 'c1' });
    store.addShare(share('aaaa', 1));
    store.addShare({ ...share('bbbb', 2), upTo: { messageId: 'm9', agentName: 'builder' } });
    const again = new Store(reopen());
    expect(again.listShares()).toEqual([{ ...share('bbbb', 2), upTo: { messageId: 'm9', agentName: 'builder' } }, share('aaaa', 1)]);
    expect(again.getShare('aaaa')).toEqual(share('aaaa', 1));
  });

  it('keeps how many files went along and their gist, and a files gist left without its page', () => {
    const store = new Store(db);
    store.create({ ...sampleConversation(), id: 'c1' });
    store.addShare({ ...share('aaaa', 1), files: 3, filesGist: 'ffff' });
    store.addShare({ ...share('bbbb', 2), url: '', files: 1, unfinished: true });
    const again = new Store(reopen());
    expect(again.getShare('aaaa')).toEqual({ ...share('aaaa', 1), files: 3, filesGist: 'ffff' });
    expect(again.getShare('bbbb')).toEqual({ ...share('bbbb', 2), url: '', files: 1, unfinished: true });

    // Shares from before schema version 16 took no files along.
    restoreProjectSchema54();
    db.exec(`DROP TABLE project_attachments;
             ALTER TABLE conversations DROP COLUMN task_unshared; ALTER TABLE messages DROP COLUMN task_wake; ALTER TABLE conversation_groups DROP COLUMN task_root; ALTER TABLE conversation_groups DROP COLUMN task_plan; DROP TABLE task_cards; DROP TABLE task_messages; ALTER TABLE conversation_groups DROP COLUMN task_since; ALTER TABLE conversation_groups DROP COLUMN task_goal; ALTER TABLE conversations DROP COLUMN task_purpose; ALTER TABLE conversations DROP COLUMN task_purpose_by; ALTER TABLE conversations DROP COLUMN task_read_seq; ALTER TABLE conversations DROP COLUMN task_joined_seq; DROP TABLE suggestions; DROP TABLE cli_sessions; ALTER TABLE messages DROP COLUMN usage_question_id; ALTER TABLE messages DROP COLUMN auto_fix; ALTER TABLE provider_settings DROP COLUMN native_on; ALTER TABLE provider_accounts DROP COLUMN native_on; ALTER TABLE model_backends DROP COLUMN model_limits; ALTER TABLE conversations DROP COLUMN steer; ALTER TABLE messages DROP COLUMN steered; ALTER TABLE conversation_agents DROP COLUMN limits; ALTER TABLE preset_agents DROP COLUMN limits;
             ALTER TABLE shares DROP COLUMN files; ALTER TABLE shares DROP COLUMN files_gist; ALTER TABLE shares DROP COLUMN unfinished;
             ALTER TABLE conversations DROP COLUMN branch;
             DROP TABLE memories; DROP TABLE schedule_attachments; DROP TABLE task_requests; DROP TABLE push_subscriptions; DROP TABLE secrets; ALTER TABLE conversations DROP COLUMN lead_review; ALTER TABLE messages DROP COLUMN review; ALTER TABLE conversations DROP COLUMN pinned_at; DROP TABLE notifications; ALTER TABLE schedules DROP COLUMN goal; ALTER TABLE schedules DROP COLUMN tracking; ALTER TABLE schedules DROP COLUMN hook; ALTER TABLE schedules DROP COLUMN hook_hash; ALTER TABLE messages DROP COLUMN event; ALTER TABLE messages DROP COLUMN tracked; ALTER TABLE schedules DROP COLUMN watch; ALTER TABLE schedules DROP COLUMN command; ALTER TABLE schedules DROP COLUMN command_only; ALTER TABLE messages DROP COLUMN event_source; ALTER TABLE conversations DROP COLUMN checks; ALTER TABLE presets DROP COLUMN checks; ALTER TABLE messages DROP COLUMN checks; DROP TABLE check_baselines; DROP TABLE outbox; DROP TABLE auth_sessions; DROP TABLE auth_codes;
             DROP TABLE provider_accounts; ALTER TABLE provider_settings DROP COLUMN account_label;
             ALTER TABLE conversation_agents DROP COLUMN account; ALTER TABLE preset_agents DROP COLUMN account;
             ALTER TABLE agent_sessions DROP COLUMN account;
             ALTER TABLE conversations DROP COLUMN extra_cwds; ALTER TABLE messages DROP COLUMN more_changes;
             DROP TABLE model_backends; ALTER TABLE agent_sessions DROP COLUMN permission; ALTER TABLE agent_sessions DROP COLUMN by_cli; ALTER TABLE provider_settings DROP COLUMN sandbox_terminal;
             DROP TABLE deleted_endpoints; ALTER TABLE agent_sessions DROP COLUMN backend;
             PRAGMA user_version = 15;`);
    const migrated = new Store(reopen());
    expect(migrated.getShare('aaaa')).toEqual(share('aaaa', 1));
    expect(migrated.getShare('bbbb')).toEqual({ ...share('bbbb', 2), url: '' });
  });

  it('puts a share in the place of its files gist, recorded while it was made, in one step', () => {
    const store = new Store(db);
    store.create({ ...sampleConversation(), id: 'c1' });
    store.addShare({ ...share('ffff', 1), url: '', files: 2, unfinished: true });
    store.addShare(share('aaaa', 2));
    store.replaceShare('ffff', { ...share('bbbb', 3), files: 2, filesGist: 'ffff' });
    expect(store.listShares()).toEqual([{ ...share('bbbb', 3), files: 2, filesGist: 'ffff' }, share('aaaa', 2)]);
    expect(store.getShare('ffff')).toBeUndefined();
  });

  it("gives a share kept with the viewer's address, from before share links, the share link of the same gist, which link previews read", () => {
    const store = new Store(db);
    store.create({ ...sampleConversation(), id: 'c1' });
    const [a, b, c] = ['a1b2c3d4e5f60718293a4b5c6d7e8f90', 'b'.repeat(32), 'c'.repeat(32)];
    store.addShare({ ...share(a, 1), url: `https://harnessrelay.app/share/#me/${a}` });
    store.addShare({ ...share(b, 2), url: `https://harnessrelay.app/share/#${b}` });
    // Read on gistpreview.github.io, from before the viewer: as it was.
    store.addShare({ ...share(c, 3), url: `https://gistpreview.github.io/?${c}` });
    const again = new Store(reopen());
    expect(again.getShare(a)!.url).toBe(`https://share.harnessrelay.app/me/${a}`);
    expect(again.getShare(b)!.url).toBe(`https://share.harnessrelay.app/${b}`);
    expect(again.getShare(c)!.url).toBe(`https://gistpreview.github.io/?${c}`);
    expect(again.listShares().map((x) => x.url)).toEqual([
      `https://gistpreview.github.io/?${c}`,
      `https://share.harnessrelay.app/${b}`,
      `https://share.harnessrelay.app/me/${a}`,
    ]);
  });

  it('says when its conversation was deleted, and forgets a share', () => {
    const store = new Store(db);
    store.addShare(share('aaaa', 1));
    expect(store.listShares()).toEqual([{ ...share('aaaa', 1), conversationGone: true }]);
    store.deleteShare('aaaa');
    expect(store.listShares()).toEqual([]);
    expect(store.getShare('aaaa')).toBeUndefined();
  });
});

describe('Store search', () => {
  const msg = (id: string, kind: 'user' | 'agent' | 'system', text: string): ChatMessage => ({
    id,
    author: kind === 'agent' ? { kind, agentId: 'a1' } : { kind },
    createdAt: 1,
    parts: [{ type: 'text', text }],
    status: 'done',
  });

  function seed(store: Store): void {
    const add = (id: string, title: string, updatedAt: number, messages: ChatMessage[]) => {
      const conv: Conversation = { ...sampleConversation(), id, title, updatedAt, messages: [] };
      store.create(conv);
      for (const m of messages) {
        conv.messages.push(m);
        store.saveMessage(id, m);
      }
    };
    add('react', 'Sidebar layout', 30, [
      msg('r1', 'user', 'How do I make the React sidebar collapsible?'),
      msg('r2', 'agent', 'Use a CSS grid and a toggle. The sidebar keeps its width…'),
    ]);
    add('zh', '資料庫遷移', 20, [msg('z1', 'user', '請幫我把 SQLite 資料庫的 schema 升級，順便加上索引')]);
    add('title', 'React hooks notes', 10, []);
    add('system', 'Quiet', 40, [msg('s1', 'system', 'React stopped')]);
    add('like', 'Odd', 5, [msg('l1', 'user', 'progress is 100% done_now')]);
  }

  it('finds conversations by what was written in them, every word, ignoring case', () => {
    const store = new Store(db);
    seed(store);
    expect(store.search('')).toEqual([]);
    // Title matches first, then the most recent; system notes are not searched.
    expect(store.search('react').map((r) => r.id)).toEqual(['title', 'react']);
    expect(store.search('REACT collapsible').map((r) => r.id)).toEqual(['react']);
    expect(store.search('react nothing-like-this')).toEqual([]);
    // Words may be found in different messages, or in the title.
    expect(store.search('layout toggle').map((r) => r.id)).toEqual(['react']);
    // Chinese: any part of a word.
    expect(store.search('資料庫').map((r) => r.id)).toEqual(['zh']);
    expect(store.search('索引').map((r) => r.id)).toEqual(['zh']);
    // % and _ are plain characters.
    expect(store.search('100%').map((r) => r.id)).toEqual(['like']);
    expect(store.search('e_n').map((r) => r.id)).toEqual(['like']);
    expect(store.search('0_d')).toEqual([]);
  });

  it('says what a branched conversation was branched from: its title now, or as it was once deleted', () => {
    const store = new Store(db);
    seed(store);
    const branch = (id: string, fromId: string) =>
      store.create({ ...sampleConversation(), id, title: `Sidebar ${id}`, branch: { fromId, fromTitle: 'Old name', afterId: 'r2' } });
    branch('kept', 'react');
    branch('orphan', 'gone');
    const hits = Object.fromEntries(store.search('sidebar').map((r) => [r.id, r.branchFrom]));
    expect(hits).toEqual({ react: undefined, kept: 'Sidebar layout', orphan: 'Old name' });
  });

  it('says where it matched and in how many messages', () => {
    const store = new Store(db);
    seed(store);
    const [hit] = store.search('sidebar');
    expect(hit).toMatchObject({ id: 'react', title: 'Sidebar layout', updatedAt: 30, matches: 2 });
    expect(hit!.snippet).toContain('sidebar');
    expect(store.search('hooks')[0]).toEqual({ id: 'title', title: 'React hooks notes', updatedAt: 10, matches: 0 });
  });

  it('searches replies that are still being written', () => {
    const store = new Store(db);
    const conv: Conversation = { ...sampleConversation(), messages: [] };
    store.create(conv);
    const reply = { ...msg('live', 'agent', 'streaming answer about kubernetes'), status: 'streaming' as const };
    conv.messages.push(reply);
    store.saveMessage(conv.id, reply); // debounced, not written yet
    expect(store.search('kubernetes').map((r) => r.id)).toEqual([conv.id]);
  });
});

describe('Store write errors', () => {
  it('keeps streamed messages pending and retries when a batched write fails, instead of throwing from the timer', () => {
    vi.useFakeTimers();
    try {
      const store = new Store(db);
      const conv = sampleConversation();
      store.create(conv);
      conv.messages.push(userMsg);
      const original = (store as any).writeMessages.bind(store);
      let failures = 1;
      (store as any).writeMessages = (...args: unknown[]) => {
        if (failures-- > 0) throw new Error('database is locked');
        return original(...args);
      };
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      store.saveMessage(conv.id, userMsg); // batched: written by a timer
      expect(() => vi.advanceTimersByTime(1000)).not.toThrow();
      expect(errors).toHaveBeenCalled();
      vi.advanceTimersByTime(5000); // the retry
      errors.mockRestore();
      expect(new Store(db).get(conv.id)!.messages.map((m) => m.id)).toEqual(['m1']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('SettingsStore (SQLite)', () => {
  it("leaves an Antigravity account's saved default model for agy's own when it is not one of Google's", () => {
    const s = new SettingsStore(openDatabase(':memory:'));
    const work = s.addAccount('antigravity', 'Work');
    s.updateAccount('antigravity', '', { defaultModel: 'claude-sonnet-5-5-thinking' });
    s.updateAccount('antigravity', work, { defaultModel: 'gemini-3.8-flash' });
    expect(s.defaultModel('antigravity')).toBe('');
    expect(s.defaultModel('antigravity', work)).toBe('gemini-3.8-flash');
    // Other CLIs keep theirs, whoever made the model.
    s.updateAccount('copilot', '', { defaultModel: 'claude-opus-5-5' });
    expect(s.defaultModel('copilot')).toBe('claude-opus-5-5');
  });

  it('persists provider settings and keeps the database private', () => {
    const s = new SettingsStore(db);
    s.update('grok', { apiKey: 'xai-1234567890', bin: '/opt/grok' });
    s.updateAccount('grok', '', { defaultModel: 'grok-4.7', defaultEffort: 'high' });
    s.setDefaultCwd('/work');

    const again = new SettingsStore(reopen());
    expect(again.bin('grok')).toBe('/opt/grok');
    expect(again.defaultModel('grok')).toBe('grok-4.7');
    expect(again.defaultEffort('grok')).toBe('high');
    expect(again.env('grok').XAI_API_KEY).toBe('xai-1234567890');
    expect(again.view().providers.find((p) => p.provider === 'grok')!.apiKeyMasked).toBe('••••');
    expect(again.defaultCwd).toBe('/work');
    // (Windows has no permission bits: the user's own folder keeps it private there.)
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('gives each CLI its own home in the agent home folder, in place of the one the server was started with', () => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', '/users/me/.claude-personal');
    vi.stubEnv('CODEX_HOME', '');
    try {
      const s = new SettingsStore(db);
      // Off: each CLI keeps the home it would have anyway.
      expect(s.agentHomeFor('claude')).toBeUndefined();
      expect(s.env('claude').CLAUDE_CONFIG_DIR).toBe('/users/me/.claude-personal');

      const home = join(dir, 'relay-agents');
      s.setAgentHome(home);
      s.setAgentsViewUrl('http://127.0.0.1:9999');
      s.setAgentsViewLink('https://my-computer.tail1234.ts.net:9999/');
      const again = new SettingsStore(reopen());
      expect(again.env('claude').CLAUDE_CONFIG_DIR).toBe(join(home, 'claude'));
      expect(again.env('codex').CODEX_HOME).toBe(join(home, 'codex'));
      expect(again.env('grok').GROK_HOME).toBe(join(home, 'grok'));
      // Only its own variable: Claude Code does not get Codex's home.
      expect(again.env('claude').CODEX_HOME).toBe('');
      // Created, since Codex refuses a CODEX_HOME that does not exist.
      expect(statSync(join(home, 'codex')).isDirectory()).toBe(true);
      expect(again.view()).toMatchObject({
        agentHome: home,
        agentsViewUrl: 'http://127.0.0.1:9999',
        agentsViewLink: 'https://my-computer.tail1234.ts.net:9999/',
      });

      again.setAgentHome('');
      again.setAgentsViewUrl('');
      const off = new SettingsStore(reopen());
      expect(off.env('claude').CLAUDE_CONFIG_DIR).toBe('/users/me/.claude-personal');
      expect(off.view()).toMatchObject({ agentHome: '', agentsViewUrl: '' });
      // The open agents' homes are back in the data folder, and the folder they were in is remembered:
      // a run is kept from what runs kept there, and a deleted conversation's state goes from there too.
      expect(off.openAgentHome('opencode')).toBe(join(OPEN_HOMES_DIR, 'opencode'));
      expect(off.openAgentHomes('opencode')).toEqual([join(OPEN_HOMES_DIR, 'opencode'), join(home, 'opencode')]);
      expect(JSON.parse(off.env('opencode')[OPEN_AGENT_ROOTS_ENV]!)).toEqual([home]);
      off.setAgentHome(home);
      expect(new SettingsStore(reopen()).openAgentRoots()).toEqual([home, OPEN_HOMES_DIR]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('still points the CLI at its home when the folder cannot be created, and says so', () => {
    const blocker = join(dir, 'a-file');
    writeFileSync(blocker, '');
    const s = new SettingsStore(db);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      s.setAgentHome(blocker); // a file: its subfolders cannot be made
      expect(s.env('codex').CODEX_HOME).toBe(join(blocker, 'codex'));
      expect(s.env('codex').CODEX_HOME).toBe(join(blocker, 'codex'));
      // Said once for each folder, not again on every run.
      expect(warn.mock.calls.filter(([m]) => String(m).includes(`could not create ${join(blocker, 'codex')}`))).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("keeps what each CLI's runs leave out, only what that CLI can leave out", () => {
    const s = new SettingsStore(db);
    s.updateAccount('grok', '', { nativeOff: ['instructions', 'mcp', 'skills', 'mcp'] });
    s.updateAccount('claude', '', { nativeOff: ['memory', 'instructions'] });

    const again = new SettingsStore(reopen());
    expect(again.nativeOff('grok')).toEqual(['skills', 'mcp']); // Grok cannot leave out instruction files
    expect(again.nativeOff('claude')).toEqual(['instructions', 'memory']);
    expect(again.nativeOff('codex')).toEqual([]);
    expect(again.view().providers.find((p) => p.provider === 'grok')!.accounts[0]!.nativeOff).toEqual(['skills', 'mcp']);
    again.updateAccount('claude', '', { nativeOff: [] });
    const cleared = new SettingsStore(reopen());
    expect(cleared.nativeOff('claude')).toEqual([]);

    // Hooks, subagents and plugins: Claude Code all three, Codex no subagents, Grok only hooks.
    cleared.updateAccount('claude', '', { nativeOff: ['plugins', 'agents', 'hooks'] });
    cleared.updateAccount('codex', '', { nativeOff: ['plugins', 'agents', 'hooks'] });
    cleared.updateAccount('grok', '', { nativeOff: ['plugins', 'agents', 'hooks', 'skills'] });
    const later = new SettingsStore(reopen());
    expect(later.nativeOff('claude')).toEqual(['hooks', 'agents', 'plugins']);
    expect(later.nativeOff('codex')).toEqual(['hooks', 'plugins']);
    expect(later.nativeOff('grok')).toEqual(['skills', 'hooks']);
  });

  it('keeps whether OpenHands may use a terminal in the sandbox: off until turned on, only for OpenHands', () => {
    const s = new SettingsStore(db);
    expect(s.sandboxTerminal('openhands')).toBe(false);
    expect(s.view().providers.find((p) => p.provider === 'openhands')!.sandboxTerminal).toBe(false);
    s.update('openhands', { sandboxTerminal: true });
    s.update('opencode', { sandboxTerminal: true }); // needs none: stays off
    const again = new SettingsStore(reopen());
    expect(again.sandboxTerminal('openhands')).toBe(true);
    expect(again.sandboxTerminal('opencode')).toBe(false);
    expect(again.view().providers.find((p) => p.provider === 'openhands')!.sandboxTerminal).toBe(true);
    // Other changes keep it; turning it off is kept too.
    again.updateAccount('openhands', '', { defaultModel: 'openai/gpt-5.4-nano' });
    const later = new SettingsStore(reopen());
    expect(later.sandboxTerminal('openhands')).toBe(true);
    later.update('openhands', { sandboxTerminal: false });
    expect(new SettingsStore(reopen()).sandboxTerminal('openhands')).toBe(false);
  });

  it("keeps the single items each CLI's runs leave out, only kinds that CLI can leave out alone", () => {
    const s = new SettingsStore(db);
    expect(s.nativeItems('claude')).toEqual({});
    s.updateAccount('claude', '', { nativeItems: { skills: ['commit', 'commit'], tools: ['WebSearch'], hooks: ['h1'], instructions: [] } });
    s.updateAccount('codex', '', { nativeItems: { hooks: ['h1'], tools: ['Bash'], mcpTools: ['["node","js"]'] } });
    s.updateAccount('grok', '', { nativeItems: { skills: ['x'] } });

    const again = new SettingsStore(reopen());
    // Claude Code cannot leave out one hook, Codex lists no built-in tools, Grok can leave out no single item.
    expect(again.nativeItems('claude')).toEqual({ skills: ['commit'], tools: ['WebSearch'] });
    expect(again.nativeItems('codex')).toEqual({ mcpTools: ['["node","js"]'], hooks: ['h1'] });
    expect(again.nativeItems('grok')).toEqual({});
    expect(again.view().providers.find((p) => p.provider === 'claude')!.accounts[0]!.nativeItems).toEqual({
      skills: ['commit'],
      tools: ['WebSearch'],
    });
    // A copy: changing it changes nothing stored.
    again.nativeItems('claude').skills!.push('other');
    expect(again.nativeItems('claude').skills).toEqual(['commit']);
    // Other updates keep them; an empty object clears them.
    again.updateAccount('claude', '', { defaultModel: 'opus' });
    again.update('claude', { bin: '/opt/claude' });
    const kept = new SettingsStore(reopen());
    expect(kept.nativeItems('claude')).toEqual({ skills: ['commit'], tools: ['WebSearch'] });
    kept.updateAccount('claude', '', { nativeItems: {} });
    expect(new SettingsStore(reopen()).nativeItems('claude')).toEqual({});
  });

  it('keeps API keys in the system keyring, never in the database', () => {
    const keyring = fakeKeyring();
    const s = new SettingsStore(db, keyring);
    s.update('claude', { apiKey: 'sk-ant-secret-1234' });
    s.update('codex', { bin: '/opt/codex' });

    expect(keyring.data.get('claude-api-key')).toBe('sk-ant-secret-1234');
    expect(storedKeys()).toEqual(['', '']);
    expect(s.env('claude').ANTHROPIC_API_KEY).toBe('sk-ant-secret-1234');
    const view = (v: SettingsStore) => Object.fromEntries(v.view().providers.map((p) => [p.provider, p.apiKeyStorage]));
    expect(view(s)).toEqual({
      claude: 'keychain',
      codex: undefined,
      grok: 'keychain',
      antigravity: 'keychain',
      copilot: 'keychain',
      muse: 'keychain',
    });

    const again = new SettingsStore(reopen(), keyring);
    expect(again.env('claude').ANTHROPIC_API_KEY).toBe('sk-ant-secret-1234');
    expect(again.view().providers[0]!.apiKeyMasked).toBe('••••');

    again.update('claude', { apiKey: null });
    expect(keyring.data.has('claude-api-key')).toBe(false);
    expect(new SettingsStore(reopen(), keyring).env('claude').ANTHROPIC_API_KEY).toBe(process.env.ANTHROPIC_API_KEY);
    expect(readFileSync(file).includes('sk-ant-secret')).toBe(false);
  });

  it('moves keys saved in the database into the keyring and scrubs them', () => {
    new SettingsStore(db).update('grok', { apiKey: 'xai-old-plaintext' });
    expect(storedKeys()).toEqual(['xai-old-plaintext']);

    const keyring = fakeKeyring();
    const s = new SettingsStore(reopen(), keyring);
    expect(keyring.data.get('grok-api-key')).toBe('xai-old-plaintext');
    expect(storedKeys()).toEqual(['']);
    expect(s.env('grok').XAI_API_KEY).toBe('xai-old-plaintext');
    // Checked while the database is still open (closing would checkpoint it anyway).
    for (const f of [file, `${file}-wal`]) {
      expect(statSync(f, { throwIfNoEntry: false }) ? readFileSync(f).includes('xai-old-plaintext') : false).toBe(false);
    }
  });

  it('leaves a key in the database when the keyring refuses it, and reports failed saves', () => {
    new SettingsStore(db).update('grok', { apiKey: 'xai-stays-here' });
    const broken: SecretStore = {
      storage: 'secret-service',
      get: () => null,
      set: () => {
        throw new Error('collection is locked');
      },
      delete: () => {},
    };
    const s = new SettingsStore(reopen(), broken);
    expect(s.env('grok').XAI_API_KEY).toBe('xai-stays-here');
    expect(storedKeys()).toEqual(['xai-stays-here']);
    expect(s.view().providers.find((p) => p.provider === 'grok')!.apiKeyStorage).toBe('database');

    expect(() => s.update('claude', { apiKey: 'sk-ant-x' })).toThrow(/collection is locked/);
    expect(s.env('claude').ANTHROPIC_API_KEY).toBe(process.env.ANTHROPIC_API_KEY);
    s.update('grok', { apiKey: null }); // removing still works, and clears the database copy
    expect(storedKeys()).toEqual(['']);
  });
});

describe('SettingsStore accounts', () => {
  it('names every account folder it keeps, where they are and were, and makes them before they sign in', () => {
    const s = new SettingsStore(db);
    const mode = (d: string) => statSync(d).mode & 0o777;
    // No CLIs' own folder: the other accounts' folders in Harness Relay's data folder, made owner-only as each is added
    // and recorded as Harness Relay's (beside those the file's earlier tests left there, recorded the first time).
    s.makeSignInHomes();
    const before = new Set(s.signInHomes());
    const work = s.addAccount('claude', 'Work');
    expect(s.signInHomes().filter((h) => !before.has(h))).toEqual([join(ACCOUNTS_DIR, `claude-${work}`)]);
    expect(s.isAccountFolder(join(ACCOUNTS_DIR, `claude-${work}`))).toBe(true);
    if (process.platform !== 'win32') expect(mode(join(ACCOUNTS_DIR, `claude-${work}`))).toBe(0o700);
    // In the CLIs' own folder, each default account's too (not the open agents', which are no accounts), made as it is set.
    const home = join(dir, 'agents');
    s.setAgentHome(home);
    for (const d of ['claude', 'codex', 'grok', `claude-${work}`]) {
      expect(s.isAccountFolder(join(home, d)), d).toBe(true);
      if (process.platform !== 'win32') expect(mode(join(home, d)), d).toBe(0o700);
    }
    expect(existsSync(join(home, 'opencode'))).toBe(false);
    const second = s.addAccount('codex', 'Second');
    expect(s.signInHomes()).toEqual(
      expect.arrayContaining([join(home, 'claude'), join(home, 'codex'), join(home, `claude-${work}`), join(home, `codex-${second}`)]),
    );
    expect(s.signInHomes()).not.toContain(join(home, 'opencode'));
    // Moved elsewhere: the folders where they were stay on the list.
    const moved = join(dir, 'agents-moved');
    s.setAgentHome(moved);
    expect(s.signInHomes()).toEqual(expect.arrayContaining([join(home, 'claude'), join(moved, 'claude'), join(moved, `codex-${second}`)]));
    // A removed account's copy left where the folder was: still on the list (Harness Relay made it). Nothing else there:
    // a user's own `claude-code`, a folder named as an account's a run made (`grok-3c3c3c3c`), a copy of an account's
    // folder (its files, not its identity), a link planted there pointing at a project; but the user's own link to an
    // account folder, by both names (`protectedReads()` adds the real one).
    s.removeAccount('codex', second);
    expect(s.signInHomes()).toEqual(expect.arrayContaining([join(home, `codex-${second}`), join(ACCOUNTS_DIR, `claude-${work}`)]));
    const project = join(dir, 'project');
    mkdirSync(project);
    const others = [
      'notes',
      'claude-Old Notes',
      'opencode-1a2b3c4d',
      'claude-code',
      'codex-cli',
      'grok-1',
      'claude-1A2B3C4D',
      'grok-3c3c3c3c',
    ];
    for (const d of others) mkdirSync(join(home, d), { recursive: true });
    cpSync(join(home, 'claude'), join(home, 'claude-6f6f6f6f'), { recursive: true });
    others.push('claude-6f6f6f6f');
    if (process.platform !== 'win32') {
      symlinkSync(project, join(home, 'codex-0badc0de'));
      others.push('codex-0badc0de');
      symlinkSync(join(home, 'grok'), join(home, 'grok-7a7a7a7a'));
      expect(s.signInHomes()).toContain(join(home, 'grok-7a7a7a7a'));
    }
    for (const d of others) expect(s.signInHomes(), d).not.toContain(join(home, d));
    expect(s.isAccountFolder(project)).toBe(false);
    // As the server starts: one of the folders it makes, replaced by a link (to a project), is not recorded through it.
    rmSync(join(moved, 'copilot'), { recursive: true, force: true });
    if (process.platform !== 'win32') {
      symlinkSync(project, join(moved, 'copilot'));
      new SettingsStore(db).makeSignInHomes();
      expect(new SettingsStore(db).signInHomes()).not.toContain(join(moved, 'copilot'));
    }
    // A folder gone while the server runs, made again (by the CLI, or now): recorded as it is now, as its account runs,
    // a default account's in the CLIs' own folder alike.
    for (const [folder, id] of [
      [`claude-${work}`, work],
      ['grok', ''],
    ] as const) {
      rmSync(join(moved, folder), { recursive: true, force: true });
      mkdirSync(join(moved, folder));
      expect(s.isAccountFolder(join(moved, folder)), folder).toBe(false);
      s.env(id ? 'claude' : 'grok', id);
      expect(s.isAccountFolder(join(moved, folder)), folder).toBe(true);
    }
    // The first time (an earlier version's folders, none recorded yet): those in the CLIs' own folder and the data
    // folder's for accounts are recorded, removed accounts' copies among them (folders, not links); never one in a folder
    // the CLIs' own folder has left, nor one made there later.
    const upgradedDb = openDatabase(':memory:');
    const earlier = join(dir, 'earlier');
    const left = join(dir, 'left-before'); // a folder the CLIs' own folder was in before, as an earlier version recorded
    upgradedDb.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run('open_agent_roots', JSON.stringify([left]));
    const upgraded = new SettingsStore(upgradedDb);
    const [inRoot, inData, gone, inLeft] = [
      join(earlier, 'grok-1a1a1a1a'),
      join(ACCOUNTS_DIR, 'copilot-2b2b2b2b'),
      join(earlier, 'codex-4d4d4d4d'),
      join(left, 'codex-8e8e8e8e'),
    ];
    for (const d of [inRoot, inData, inLeft, join(earlier, 'claude'), join(left, 'claude')]) mkdirSync(d, { recursive: true });
    if (process.platform !== 'win32') symlinkSync(project, gone);
    upgraded.setAgentHome(earlier);
    expect(upgraded.signInHomes()).toEqual(expect.arrayContaining([inRoot, inData, join(earlier, 'claude')]));
    for (const d of [gone, inLeft, join(left, 'claude')]) expect(upgraded.signInHomes(), d).not.toContain(d);
    mkdirSync(join(earlier, 'grok-5e5e5e5e'));
    upgraded.makeSignInHomes();
    expect(upgraded.signInHomes()).not.toContain(join(earlier, 'grok-5e5e5e5e'));
    // The folders the CLIs' own folder was in before, but those in use now (compared as folders on disk, not by
    // spelling alone, and never the data folder's own for open agents or accounts while those are in use).
    const formerStore = new SettingsStore(openDatabase(':memory:'));
    const [firstHome, secondHome] = [join(dir, 'former-1'), join(dir, 'former-2')];
    formerStore.setAgentHome(firstHome);
    formerStore.setAgentHome(secondHome);
    expect(formerStore.formerAgentHomes()).toEqual([firstHome]);
    formerStore.setAgentHome('');
    expect(formerStore.formerAgentHomes()).toEqual([firstHome, secondHome]);
    // Another spelling of the same folder (a link, or letter case on macOS/Windows) is not a former folder of itself,
    // nor listed twice once moved on.
    if (process.platform !== 'win32') {
      const aliasStore = new SettingsStore(openDatabase(':memory:'));
      const realFirst = join(dir, 'SameCase');
      const linkFirst = join(dir, 'same-case-link');
      mkdirSync(realFirst, { recursive: true });
      symlinkSync(realFirst, linkFirst);
      aliasStore.setAgentHome(linkFirst);
      aliasStore.setAgentHome(realFirst);
      expect(aliasStore.formerAgentHomes()).toEqual([]);
      if (process.platform === 'darwin') {
        aliasStore.setAgentHome(join(dir, 'samecase'));
        expect(aliasStore.formerAgentHomes()).toEqual([]);
      }
      aliasStore.setAgentHome(secondHome);
      expect(aliasStore.formerAgentHomes()).toEqual([linkFirst]);
      // Non-existent folders beneath a symlinked parent (or different letter case on macOS) match via canonicalPath().
      const goneStore = new SettingsStore(openDatabase(':memory:'));
      goneStore.setAgentHome(join(linkFirst, 'not-created-yet'));
      goneStore.setAgentHome(join(realFirst, 'not-created-yet'));
      expect(goneStore.formerAgentHomes()).toEqual([]);
      if (process.platform === 'darwin') {
        goneStore.setAgentHome(join(realFirst, 'Not-Created-Yet'));
        expect(goneStore.formerAgentHomes()).toEqual([]);
      }
    }
    // Setting the CLIs' own folder to `<data>/agent-homes` (or `<data>/accounts`) and later clearing it never lists
    // the open agents' or accounts' current homes as a former folder to delete.
    const dataHomesStore = new SettingsStore(openDatabase(':memory:'));
    dataHomesStore.setAgentHome(OPEN_HOMES_DIR);
    dataHomesStore.setAgentHome(ACCOUNTS_DIR);
    dataHomesStore.setAgentHome('');
    expect(dataHomesStore.formerAgentHomes()).toEqual([]);
    // What is recorded: a folder's inode and birth time, never its device number, which a remount or a restored volume
    // can change (every folder recorded before would then be forgotten).
    const kept = join(dir, 'kept-across-remount');
    mkdirSync(kept);
    const st = statSync(kept, { bigint: true });
    const recordedDb = openDatabase(':memory:');
    recordedDb
      .prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)')
      .run('account_folders', JSON.stringify([`${st.ino}:${st.birthtimeNs}`]));
    expect(new SettingsStore(recordedDb).isAccountFolder(kept)).toBe(true);
    // A new install records the first time too, even with nothing to record: a folder made in the data folder's for
    // accounts later (by a run, say) is never taken for an earlier version's.
    // (The file's earlier tests' folders moved aside meanwhile: none to record.)
    renameSync(ACCOUNTS_DIR, `${ACCOUNTS_DIR}.aside`);
    try {
      const freshDb = openDatabase(':memory:');
      new SettingsStore(freshDb).makeSignInHomes();
      const later = join(ACCOUNTS_DIR, 'copilot-9f9f9f9f');
      mkdirSync(later, { recursive: true });
      const restarted = new SettingsStore(freshDb);
      restarted.makeSignInHomes();
      expect(restarted.signInHomes()).not.toContain(later);
    } finally {
      rmSync(ACCOUNTS_DIR, { recursive: true, force: true });
      renameSync(`${ACCOUNTS_DIR}.aside`, ACCOUNTS_DIR);
    }
    // Never a default account's usual home, the user's own CLI's.
    for (const usual of ['.claude', '.codex', '.grok', '.copilot']) expect(s.signInHomes()).not.toContain(join(homedir(), usual));
    // A CLIs' own folder that is the data folder's own for accounts: the default accounts' there too.
    s.setAgentHome(ACCOUNTS_DIR);
    expect(s.signInHomes()).toEqual(expect.arrayContaining([join(ACCOUNTS_DIR, 'claude'), join(ACCOUNTS_DIR, `claude-${work}`)]));
    // One a CLI's sandbox would read as a pattern (set before Settings refused it): on the list all the same, for
    // Harness Relay's own sandbox, which takes it as a name (a CLI's run leaves it out: `runProtectedPaths()`).
    const pattern = join(dir, 'agents [work]');
    s.setAgentHome(pattern);
    expect(s.signInHomes()).toEqual(expect.arrayContaining([join(pattern, 'claude'), join(home, 'claude')]));
  });

  it("gives each account besides a CLI's default one its own home and its own key, and keeps them", () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-from-the-shell');
    vi.stubEnv('CLAUDE_CONFIG_DIR', '/users/me/.claude');
    try {
      const s = new SettingsStore(db);
      const home = join(dir, 'agents');
      s.setAgentHome(home);
      const work = s.addAccount('claude', '  Work  ');
      const alt = s.addAccount('claude', 'Alt');
      const second = s.addAccount('codex', 'Second');
      expect(work).toMatch(/^[0-9a-f]{8}$/);
      expect(new Set([work, alt, second]).size).toBe(3);
      s.updateAccount('claude', work, { apiKey: 'sk-ant-work-123456' });
      s.updateAccount('claude', '', { label: 'Personal' });

      const again = new SettingsStore(reopen());
      expect(again.accountIds('claude')).toEqual([work, alt]);
      expect(again.accountIds('codex')).toEqual([second]);
      expect(again.accountLabel('claude', work)).toBe('Work');
      expect(again.accountLabel('claude')).toBe('Personal');
      // Each account in a folder of its own; the default account as before.
      expect(again.env('claude').CLAUDE_CONFIG_DIR).toBe(join(home, 'claude'));
      expect(again.env('claude', work).CLAUDE_CONFIG_DIR).toBe(join(home, `claude-${work}`));
      expect(again.env('codex', second).CODEX_HOME).toBe(join(home, `codex-${second}`));
      expect(statSync(join(home, `codex-${second}`)).isDirectory()).toBe(true);
      // Its own key only: the key the server was started with is the default account's.
      expect(again.env('claude', work).ANTHROPIC_API_KEY).toBe('sk-ant-work-123456');
      expect(again.env('claude', alt).ANTHROPIC_API_KEY).toBeUndefined();
      expect(again.env('claude').ANTHROPIC_API_KEY).toBe('sk-ant-from-the-shell');
      expect(again.hasStoredApiKey('claude', work)).toBe(true);
      expect(again.hasStoredApiKey('claude', alt)).toBe(false);
      // An account another CLI has, or none it knows, is the default account.
      expect(again.resolveAccount('codex', work)).toBe('');
      expect(again.env('codex', work).CODEX_HOME).toBe(join(home, 'codex'));
      expect(again.accountHomes()).toEqual([join(home, `claude-${work}`), join(home, `claude-${alt}`), join(home, `codex-${second}`)]);

      // What runs turn on, each account's own, kept; ultracode only with workflows; a CLI without them none.
      again.updateAccount('claude', alt, { nativeOn: ['workflows', 'ultracode'] });
      again.updateAccount('codex', second, { nativeOn: ['workflows'] });
      expect(again.nativeOn('claude', alt)).toEqual(['workflows', 'ultracode']);
      expect(new SettingsStore(db).nativeOn('claude', alt)).toEqual(['workflows', 'ultracode']);
      expect(again.nativeOn('claude', work)).toEqual([]);
      expect(again.nativeOn('codex', second)).toEqual([]);
      again.updateAccount('claude', alt, { nativeOn: ['ultracode'] });
      expect(again.nativeOn('claude', alt)).toEqual([]);
      // Below full access, Codex's subagents are off whatever the account says; with full access, as it says.
      expect(again.runNative('codex', second, 'edit').nativeOff).toEqual(['subagents']);
      expect(again.runNative('codex', second, 'full').nativeOff).toEqual([]);
      again.updateAccount('codex', second, { nativeOff: ['subagents'] });
      expect(again.runNative('codex', second, 'full').nativeOff).toEqual(['subagents']);
      again.updateAccount('codex', second, { nativeOff: [] });
      expect(again.runNative('claude', work, 'read-only')).toEqual({ nativeOff: [], nativeItems: {}, nativeOn: [] });
      // Cline's subagents run every tool unasked: off below full access too.
      expect(again.runNative('cline', undefined, 'edit').nativeOff).toEqual(['subagents']);
      // Grok's workflows run in the background as its subagents do: on only with full access.
      again.updateAccount('grok', '', { nativeOn: ['workflows', 'ultracode'] });
      expect(again.nativeOn('grok')).toEqual(['workflows']);
      expect(again.runNative('grok', undefined, 'edit').nativeOn).toEqual([]);
      expect(again.runNative('grok', undefined, 'full').nativeOn).toEqual(['workflows']);
      again.updateAccount('grok', '', { nativeOn: [] });
      expect(again.runNative('cline', undefined, 'full').nativeOff).toEqual([]);

      const claude = again.view().providers.find((p) => p.provider === 'claude')!;
      const run = { defaultModel: '', defaultEffort: '', nativeOff: [], nativeItems: {}, nativeOn: [] };
      expect(claude.accounts).toEqual([
        { id: '', label: 'Personal', apiKeyMasked: '', apiKeyStorage: 'database', home: join(home, 'claude'), ...run },
        { id: work, label: 'Work', apiKeyMasked: '••••', apiKeyStorage: 'database', home: join(home, `claude-${work}`), ...run },
        { id: alt, label: 'Alt', apiKeyMasked: '', apiKeyStorage: 'database', home: join(home, `claude-${alt}`), ...run },
      ]);
      expect(
        again
          .view()
          .providers.find((p) => p.provider === 'codex')!
          .accounts.map((a) => a.apiKeyStorage),
      ).toEqual([undefined, undefined]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("gives an account besides the default one none of the credentials in the server's environment", () => {
    const inherited = {
      ANTHROPIC_API_KEY: 'sk-ant-shell',
      ANTHROPIC_AUTH_TOKEN: 'shell-bearer',
      CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-shell',
      // Claude Code's other sign-ins: a profile of Anthropic's, and workload identity federation.
      ANTHROPIC_PROFILE: 'work',
      ANTHROPIC_CONFIG_DIR: join(dir, 'anthropic-config'),
      ANTHROPIC_FEDERATION_RULE_ID: 'fdrl_shell',
      ANTHROPIC_ORGANIZATION_ID: 'org-shell',
      ANTHROPIC_WORKSPACE_ID: 'wrkspc-shell',
      ANTHROPIC_SERVICE_ACCOUNT_ID: 'svac-shell',
      ANTHROPIC_IDENTITY_TOKEN: 'jwt-shell',
      ANTHROPIC_IDENTITY_TOKEN_FILE: join(dir, 'token.jwt'),
      // Its other model providers: every switch to one (a newer version's too), their keys; and a tool's switch.
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_CODE_USE_ANTHROPIC_AWS: '1',
      CLAUDE_CODE_USE_SOMETHING_NEW: '1',
      CLAUDE_CODE_USE_POWERSHELL_TOOL: '1',
      AWS_BEARER_TOKEN_BEDROCK: 'bedrock-shell',
      ANTHROPIC_FOUNDRY_API_KEY: 'foundry-shell',
      ANTHROPIC_FOUNDRY_AUTH_TOKEN: 'foundry-token-shell',
      ANTHROPIC_AWS_API_KEY: 'aws-shell',
      CLAUDE_CODE_OAUTH_REFRESH_TOKEN: 'refresh-shell',
      CODEX_API_KEY: 'codex-shell',
      OPENAI_API_KEY: 'sk-openai-shell',
      XAI_API_KEY: 'xai-shell',
    };
    for (const [k, v] of Object.entries(inherited)) vi.stubEnv(k, v);
    try {
      const s = new SettingsStore(db);
      s.setAgentHome(join(dir, 'agents'));
      const ids = { claude: s.addAccount('claude', 'Work'), codex: s.addAccount('codex', 'Work'), grok: s.addAccount('grok', 'Work') };
      s.updateAccount('grok', ids.grok, { apiKey: 'xai-own-key' });
      const pick = (env: NodeJS.ProcessEnv) =>
        Object.fromEntries(
          Object.keys(inherited)
            .map((k) => [k, env[k]])
            .filter(([, v]) => v !== undefined),
        );
      // The default accounts keep the credentials the server was started with that are their own
      // (another provider's keys are withheld from every account: test/agent-env.test.ts).
      const anthropic = Object.fromEntries(Object.entries(inherited).filter(([k]) => !/^(CODEX|OPENAI|XAI)_/.test(k)));
      expect(pick(s.env('claude'))).toEqual(anthropic);
      // Another CLI's: no Anthropic key or token (withheld, test/agent-env.test.ts); what is not one stays.
      const notKeys = Object.fromEntries(Object.entries(anthropic).filter(([k]) => !(MODEL_KEY_VARS as readonly string[]).includes(k)));
      expect(pick(s.env('codex'))).toEqual({ CODEX_API_KEY: 'codex-shell', OPENAI_API_KEY: 'sk-openai-shell', ...notKeys });
      // The others: nothing that would sign them in as someone else, only their own key; a Claude Code
      // account its own Anthropic config folder, where Claude Code looks for the profile it signs in with.
      const others = (['claude', 'codex', 'grok'] as const).map((p) => [p, pick(s.env(p, ids[p]))]);
      expect(Object.fromEntries(others)).toEqual({
        claude: { ANTHROPIC_CONFIG_DIR: join(dir, 'agents', `claude-${ids.claude}`, 'anthropic'), CLAUDE_CODE_USE_POWERSHELL_TOOL: '1' },
        codex: notKeys,
        grok: { ...notKeys, XAI_API_KEY: 'xai-own-key' },
      });
      // Nothing of the environment signs a Claude Code account in, as the default one's sign-in order has it.
      expect(envSignIn('claude', s.env('claude'))).toBe('CLAUDE_CODE_USE_BEDROCK');
      expect(envSignIn('claude', s.env('claude', ids.claude))).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("gives the default Claude Code account in the CLIs' own folder an Anthropic config folder of its own, unless the environment names one or a profile", () => {
    for (const k of ['ANTHROPIC_CONFIG_DIR', 'ANTHROPIC_PROFILE']) vi.stubEnv(k, '');
    try {
      const s = new SettingsStore(db);
      // In the user's own home (`~/.claude`): the user's own Anthropic folder, as Claude Code takes it.
      expect(s.env('claude').ANTHROPIC_CONFIG_DIR).toBe('');
      // In Harness Relay's: its own, as its sign-in is.
      s.setAgentHome(join(dir, 'agents'));
      expect(s.env('claude').ANTHROPIC_CONFIG_DIR).toBe(join(dir, 'agents', 'claude', 'anthropic'));
      // Unless the server's environment names a folder, or a profile, for it (spaces name none).
      vi.stubEnv('ANTHROPIC_PROFILE', ' ');
      expect(s.env('claude').ANTHROPIC_CONFIG_DIR).toBe(join(dir, 'agents', 'claude', 'anthropic'));
      vi.stubEnv('ANTHROPIC_PROFILE', 'work');
      expect(s.env('claude').ANTHROPIC_CONFIG_DIR).toBe('');
      vi.stubEnv('ANTHROPIC_PROFILE', '');
      vi.stubEnv('ANTHROPIC_CONFIG_DIR', join(dir, 'mine'));
      expect(s.env('claude').ANTHROPIC_CONFIG_DIR).toBe(join(dir, 'mine'));
      // Another CLI keeps what the server's environment has: no sign-in of its own.
      expect(s.env('codex').ANTHROPIC_CONFIG_DIR).toBe(join(dir, 'mine'));
      vi.stubEnv('ANTHROPIC_CONFIG_DIR', '');
      expect(s.env('codex').ANTHROPIC_CONFIG_DIR).toBe('');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // Windows' variable names are the same in any letter case, and the copy of the environment keeps the
  // spelling they had.
  it.skipIf(process.platform !== 'win32')("leaves a credential out of another account's environment in any letter case", () => {
    vi.stubEnv('Anthropic_Profile', 'work');
    vi.stubEnv('anthropic_api_key', 'sk-ant-shell');
    vi.stubEnv('Claude_Code_Use_Bedrock', '1');
    vi.stubEnv('ClaudeCode', '1');
    try {
      const s = new SettingsStore(db);
      const work = s.addAccount('claude', 'Work');
      const names = (env: NodeJS.ProcessEnv) => Object.keys(env).map((k) => k.toUpperCase());
      expect(names(s.env('claude'))).toEqual(expect.arrayContaining(['ANTHROPIC_PROFILE', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_USE_BEDROCK']));
      for (const k of ['ANTHROPIC_PROFILE', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_USE_BEDROCK'])
        expect(names(s.env('claude', work))).not.toContain(k);
      // Claude Code's nesting variables, and an open agent's inherited keys, alike.
      expect(names(s.env('claude'))).not.toContain('CLAUDECODE');
      expect(names(s.env('opencode'))).not.toContain('ANTHROPIC_API_KEY');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('gives a Muse Code account besides the default one a home of its own and its own Meta API key only', () => {
    vi.stubEnv('META_API_KEY', 'meta-shell');
    try {
      const s = new SettingsStore(db, fakeKeyring());
      s.setAgentHome(join(dir, 'agents'));
      const team = s.addAccount('muse', 'Team');
      const pick = (env: NodeJS.ProcessEnv) => [env.META_API_KEY, env.HARNESS_RELAY_MUSE_HOME, env.HARNESS_RELAY_MUSE_KEY_ONLY];
      // The default account keeps the server's key, in Harness Relay's folder for Muse Code.
      expect(pick(s.env('muse'))).toEqual(['meta-shell', join(dir, 'agents', 'muse'), undefined]);
      // Another one: its own home, no key it did not get, and its key only (Muse keeps one sign-in per user on macOS).
      expect(pick(s.env('muse', team))).toEqual([undefined, join(dir, 'agents', `muse-${team}`), '1']);
      s.updateAccount('muse', team, { apiKey: 'meta-team' });
      expect(pick(s.env('muse', team))).toEqual(['meta-team', join(dir, 'agents', `muse-${team}`), '1']);
      expect(s.env('muse').META_API_KEY).toBe('meta-shell');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('gives each account its own default model, effort and what its runs leave out, and keeps them', () => {
    const s = new SettingsStore(db);
    s.updateAccount('claude', '', {
      defaultModel: 'opus',
      defaultEffort: 'high',
      nativeOff: ['hooks'],
      nativeItems: { skills: ['commit'] },
    });
    const work = s.addAccount('claude', 'Work');
    // A new account's home is empty: it starts with the CLI's own defaults and leaves nothing out.
    expect(s.defaultModel('claude', work)).toBe('');
    expect(s.defaultEffort('claude', work)).toBe('');
    expect(s.nativeOff('claude', work)).toEqual([]);
    expect(s.nativeItems('claude', work)).toEqual({});

    s.updateAccount('claude', work, {
      defaultModel: ' sonnet ',
      defaultEffort: 'low',
      nativeOff: ['mcp', 'skills', 'rules' as never],
      nativeItems: { tools: ['WebSearch'], hooks: ['h1'] },
    });
    const again = new SettingsStore(reopen());
    // Each its own; what the CLI cannot leave out is dropped.
    expect([again.defaultModel('claude'), again.defaultEffort('claude'), again.nativeOff('claude'), again.nativeItems('claude')]).toEqual([
      'opus',
      'high',
      ['hooks'],
      { skills: ['commit'] },
    ]);
    expect([
      again.defaultModel('claude', work),
      again.defaultEffort('claude', work),
      again.nativeOff('claude', work),
      again.nativeItems('claude', work),
    ]).toEqual(['sonnet', 'low', ['skills', 'mcp'], { tools: ['WebSearch'] }]);
    expect(again.view().providers.find((p) => p.provider === 'claude')!.accounts).toMatchObject([
      { id: '', defaultModel: 'opus', defaultEffort: 'high', nativeOff: ['hooks'], nativeItems: { skills: ['commit'] } },
      { id: work, defaultModel: 'sonnet', defaultEffort: 'low', nativeOff: ['skills', 'mcp'], nativeItems: { tools: ['WebSearch'] } },
    ]);
    // Copies: changing them changes nothing stored.
    again.nativeOff('claude', work).push('memory');
    again.nativeItems('claude', work).tools!.push('Bash');
    expect(again.nativeOff('claude', work)).toEqual(['skills', 'mcp']);
    expect(again.nativeItems('claude', work)).toEqual({ tools: ['WebSearch'] });
    // Renaming it, or the CLI's executable, keeps them.
    again.updateAccount('claude', work, { label: 'Office' });
    again.update('claude', { bin: '/opt/claude' });
    const later = new SettingsStore(reopen());
    expect(later.defaultModel('claude', work)).toBe('sonnet');

    // An account the CLI does not have (another CLI's, or one removed since) runs as the default account.
    const codex = later.addAccount('codex', 'Second');
    expect(later.defaultModel('codex', work)).toBe('');
    expect(later.defaultModel('claude', codex)).toBe('opus');
    expect(later.nativeOff('claude', 'gone')).toEqual(['hooks']);
    later.removeAccount('claude', work);
    expect(later.defaultModel('claude', work)).toBe('opus');
    expect(later.nativeItems('claude', work)).toEqual({ skills: ['commit'] });
    // Updating an account that is gone changes nothing.
    later.updateAccount('claude', work, { defaultModel: 'haiku' });
    expect(later.defaultModel('claude')).toBe('opus');
  });

  it("gives the accounts there were before schema version 20 their CLI's defaults and what it left out", () => {
    const s = new SettingsStore(db);
    s.updateAccount('claude', '', {
      defaultModel: 'opus',
      defaultEffort: 'max',
      nativeOff: ['plugins'],
      nativeItems: { tools: ['WebFetch'] },
    });
    const work = s.addAccount('claude', 'Work');
    const grok = s.addAccount('grok', 'Team');
    restoreProjectSchema54();
    db.exec(`DROP TABLE project_attachments;
             ALTER TABLE conversations DROP COLUMN task_unshared; ALTER TABLE messages DROP COLUMN task_wake; ALTER TABLE conversation_groups DROP COLUMN task_root; ALTER TABLE conversation_groups DROP COLUMN task_plan; DROP TABLE task_cards; DROP TABLE task_messages; ALTER TABLE conversation_groups DROP COLUMN task_since; ALTER TABLE conversation_groups DROP COLUMN task_goal; ALTER TABLE conversations DROP COLUMN task_purpose; ALTER TABLE conversations DROP COLUMN task_purpose_by; ALTER TABLE conversations DROP COLUMN task_read_seq; ALTER TABLE conversations DROP COLUMN task_joined_seq; DROP TABLE suggestions; DROP TABLE cli_sessions; ALTER TABLE messages DROP COLUMN usage_question_id; ALTER TABLE messages DROP COLUMN auto_fix; ALTER TABLE provider_settings DROP COLUMN native_on; ALTER TABLE provider_accounts DROP COLUMN native_on; ALTER TABLE model_backends DROP COLUMN model_limits; ALTER TABLE conversations DROP COLUMN steer; ALTER TABLE messages DROP COLUMN steered; ALTER TABLE conversation_agents DROP COLUMN limits; ALTER TABLE preset_agents DROP COLUMN limits;
             ALTER TABLE provider_accounts DROP COLUMN default_model; ALTER TABLE provider_accounts DROP COLUMN default_effort;
             ALTER TABLE provider_accounts DROP COLUMN native_off; ALTER TABLE provider_accounts DROP COLUMN native_items;
             ALTER TABLE conversations DROP COLUMN extra_cwds; ALTER TABLE messages DROP COLUMN more_changes;
             DROP TABLE model_backends; ALTER TABLE agent_sessions DROP COLUMN permission; ALTER TABLE agent_sessions DROP COLUMN by_cli; ALTER TABLE provider_settings DROP COLUMN sandbox_terminal;
             DROP TABLE deleted_endpoints; DROP TABLE memories; DROP TABLE schedule_attachments; DROP TABLE task_requests; DROP TABLE push_subscriptions; DROP TABLE secrets; ALTER TABLE conversations DROP COLUMN lead_review; ALTER TABLE messages DROP COLUMN review; ALTER TABLE conversations DROP COLUMN pinned_at; DROP TABLE notifications; ALTER TABLE schedules DROP COLUMN goal; ALTER TABLE schedules DROP COLUMN tracking; ALTER TABLE schedules DROP COLUMN hook; ALTER TABLE schedules DROP COLUMN hook_hash; ALTER TABLE messages DROP COLUMN event; ALTER TABLE messages DROP COLUMN tracked; ALTER TABLE schedules DROP COLUMN watch; ALTER TABLE schedules DROP COLUMN command; ALTER TABLE schedules DROP COLUMN command_only; ALTER TABLE messages DROP COLUMN event_source; ALTER TABLE conversations DROP COLUMN checks; ALTER TABLE presets DROP COLUMN checks; ALTER TABLE messages DROP COLUMN checks; DROP TABLE check_baselines; DROP TABLE outbox; ALTER TABLE agent_sessions DROP COLUMN backend;
             PRAGMA user_version = 19;`);
    const migrated = new SettingsStore(reopen());
    // They run as before: as the CLI did, for every account.
    expect([migrated.defaultModel('claude', work), migrated.defaultEffort('claude', work)]).toEqual(['opus', 'max']);
    expect(migrated.nativeOff('claude', work)).toEqual(['plugins']);
    expect(migrated.nativeItems('claude', work)).toEqual({ tools: ['WebFetch'] });
    // A CLI with no settings saved: the defaults, nothing left out.
    expect([migrated.defaultModel('grok', grok), migrated.nativeOff('grok', grok), migrated.nativeItems('grok', grok)]).toEqual([
      '',
      [],
      {},
    ]);
  });

  it("keeps the other accounts' homes in the data folder when the CLIs have no folder of their own", async () => {
    const { ACCOUNTS_DIR } = await import('../src/server/settings');
    const s = new SettingsStore(db);
    const id = s.addAccount('grok', 'Team');
    expect(s.accountsDir).toBe(ACCOUNTS_DIR);
    expect(s.accountHome('grok', id)).toBe(join(ACCOUNTS_DIR, `grok-${id}`));
    expect(s.accountHome('grok')).toBeUndefined(); // the CLI's usual home
  });

  it('forgets a removed account with its key, and the lead agent goes back to the default account', () => {
    const keyring = fakeKeyring();
    const s = new SettingsStore(db, keyring);
    s.setAgentHome(join(dir, 'agents'));
    const work = s.addAccount('grok', 'Work');
    const other = s.addAccount('grok', 'Other');
    s.updateAccount('grok', work, { apiKey: 'xai-work-key-1234' });
    expect(keyring.data.get(`grok-api-key-${work}`)).toBe('xai-work-key-1234');
    expect(readFileSync(file).includes('xai-work-key')).toBe(false);
    s.setLead({ provider: 'grok', account: work });
    expect(new SettingsStore(reopen(), keyring).lead).toEqual({ provider: 'grok', account: work });

    const again = new SettingsStore(db, keyring);
    expect(again.env('grok', work).XAI_API_KEY).toBe('xai-work-key-1234');
    expect(again.removeAccount('grok', work)).toBe(join(dir, 'agents', `grok-${work}`));
    expect(keyring.data.has(`grok-api-key-${work}`)).toBe(false);
    expect(again.lead).toEqual({ provider: 'grok' });
    expect(again.removeAccount('grok', work)).toBeUndefined();
    const later = new SettingsStore(reopen(), keyring);
    expect(later.accountIds('grok')).toEqual([other]);
    expect(later.lead.account).toBeUndefined();
    // A lead naming an account the CLI does not have runs as the default one.
    later.setLead({ provider: 'claude', account: other });
    expect(later.lead).toEqual({ provider: 'claude' });
  });

  it('moves an account key saved in the database into the keyring', () => {
    const s = new SettingsStore(db);
    const id = s.addAccount('claude', 'Work');
    s.updateAccount('claude', id, { apiKey: 'sk-ant-old-plaintext' });
    expect((db.prepare('SELECT api_key FROM provider_accounts').get() as { api_key: string }).api_key).toBe('sk-ant-old-plaintext');
    const keyring = fakeKeyring();
    const again = new SettingsStore(reopen(), keyring);
    expect(keyring.data.get(`claude-api-key-${id}`)).toBe('sk-ant-old-plaintext');
    expect((db.prepare('SELECT api_key FROM provider_accounts').get() as { api_key: string }).api_key).toBe('');
    expect(again.view().providers[0]!.accounts[1]).toMatchObject({ apiKeyMasked: '••••text', apiKeyStorage: 'keychain' });
  });
});

describe('Store accounts', () => {
  it('keeps the account of each member, of each template member and of each agent session', () => {
    const store = new Store(db);
    const conv = sampleConversation();
    conv.agents[1]!.account = 'ab12cd34';
    store.create(conv);
    store.saveAgentState(conv.id, 'a2', { provider: 'codex', account: 'ab12cd34', sessionId: 's-2', seen: [] });
    store.saveAgentState(conv.id, 'a1', { provider: 'claude', sessionId: 's-1', seen: [] });
    const preset: TeamPreset = {
      id: 'p-acc',
      name: 'Two accounts',
      agents: [
        { id: 'x', name: 'Rev', provider: 'grok', role: '', account: '0011aabb' },
        { id: 'y', name: 'Dev', provider: 'grok', role: '' },
      ],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 3, permission: 'read-only' },
    };
    store.savePreset(preset);

    const again = new Store(reopen());
    const loaded = again.get(conv.id)!;
    expect(loaded.agents.map((a) => a.account)).toEqual([undefined, 'ab12cd34']);
    expect('account' in loaded.agents[0]!).toBe(false);
    expect(loaded.agentState).toEqual({
      a1: { provider: 'claude', sessionId: 's-1', seen: [] },
      a2: { provider: 'codex', account: 'ab12cd34', sessionId: 's-2', seen: [] },
    });
    expect(
      again
        .listPresets()
        .find((p) => p.id === 'p-acc')!
        .agents.map((a) => a.account),
    ).toEqual(['0011aabb', undefined]);
  });
});

function fakeKeyring(): SecretStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    storage: 'keychain',
    data,
    get: (name) => data.get(name) ?? null,
    set: (name, value) => void data.set(name, value),
    delete: (name) => void data.delete(name),
  };
}

function storedKeys(): string[] {
  return (db.prepare('SELECT api_key FROM provider_settings ORDER BY provider').all() as { api_key: string }[]).map((r) => r.api_key);
}

describe('Store schedules', () => {
  const schedule: NonNullable<Conversation['schedule']> = {
    text: '每日檢查 @Builder',
    repeat: { kind: 'weekly', time: '09:00', days: [1, 3] },
    timeZone: 'Asia/Taipei',
    lang: 'zh-TW',
    enabled: true,
    approvals: 'ask',
    missed: 'run',
    newChat: false,
    updatedAt: 10,
    nextRunAt: 100,
    lastRunAt: 50,
    lastResult: 'failed',
    lastError: '工作目錄不存在',
  };

  it("keeps a conversation's schedule and the messages it sent, and lists it for the sidebar", () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    conv.schedule = schedule;
    store.saveSchedule(conv);
    const sent: ChatMessage = { ...userMsg, id: 'sent', scheduled: true };
    conv.messages.push(sent);
    store.saveMessage(conv.id, sent, true);

    const reloaded = new Store(reopen());
    expect(reloaded.get(conv.id)!.schedule).toEqual(schedule);
    expect(reloaded.get(conv.id)!.messages[0]!.scheduled).toBe(true);
    const summary = { enabled: true, nextRunAt: 100, lastResult: 'failed', timeZone: 'Asia/Taipei' };
    expect(new Store(db).list(() => false)[0]!.schedule).toEqual(summary);
    expect(reloaded.list(() => false)[0]!.schedule).toEqual(summary); // from memory
    // An interval does not depend on a time zone: the browser shows it in its own.
    reloaded.get(conv.id)!.schedule = { ...schedule, repeat: { kind: 'interval', hours: 2 } };
    expect(reloaded.list(() => false)[0]!.schedule).toEqual({ enabled: true, nextRunAt: 100, lastResult: 'failed' });
    // No set times: the sidebar says so, from the database and from memory.
    const manual = { ...schedule, repeat: { kind: 'manual' as const }, nextRunAt: undefined };
    reloaded.get(conv.id)!.schedule = manual;
    expect(reloaded.list(() => false)[0]!.schedule).toEqual({ enabled: true, lastResult: 'failed', manual: true });
    reloaded.saveSchedule(reloaded.get(conv.id)!);
    expect(new Store(db).list(() => false)[0]!.schedule).toEqual({ enabled: true, lastResult: 'failed', manual: true });
  });

  it("keeps a reply's tracked run (schema 34), so a Retry of it goes on with the goal after a restart", () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    const tracked = { sourceId: conv.id, due: 100, attempt: 1, retries: false };
    const reply: ChatMessage = { ...agentMsg, id: 'tracked-reply', tracked };
    conv.messages.push(reply);
    store.saveMessage(conv.id, reply, true);
    expect(new Store(reopen()).get(conv.id)!.messages.find((m) => m.id === 'tracked-reply')!.tracked).toEqual(tracked);
  });

  it('lists a conversation whose latest reply says its tracked goal is held up as needing the user, from memory and after a restart', () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    const held: ChatMessage = {
      ...agentMsg,
      id: 'held-reply',
      parts: [
        { type: 'text', text: 'CI is red.' },
        { type: 'progress', status: 'blocked', text: 'Needs a deploy key' },
      ],
    };
    conv.messages.push(held);
    store.saveMessage(conv.id, held, true);
    const listed = (s: Store) => s.list(() => false).find((c) => c.id === conv.id)!;
    expect(listed(store).blocked).toBe(true);
    expect(listed(new Store(reopen())).blocked).toBe(true);
    // A later reply that says nothing of it (to the user's answer): no longer.
    const later: ChatMessage = { ...agentMsg, id: 'later-reply', parts: [{ type: 'text', text: 'Done, thanks.' }] };
    const again = new Store(db);
    const live = again.get(conv.id)!;
    live.messages.push(later);
    again.saveMessage(conv.id, later, true);
    expect(listed(again).blocked).toBeUndefined();
    expect(listed(new Store(reopen())).blocked).toBeUndefined();
  });

  it('lists what a task waiting for review did not pass on, as its review note says, from memory and after a restart', () => {
    let store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    const add = (m: ChatMessage) => {
      store.get(conv.id)!.messages.push(m);
      store.saveMessage(conv.id, m, true);
    };
    const note = (id: string, part: Extract<MessagePart, { type: 'text' }>): ChatMessage => ({
      id,
      author: { kind: 'system' },
      createdAt: 1,
      parts: [part],
      status: 'done',
    });
    const listed = () => {
      const liveSummary = store.list(() => false).find((c) => c.id === conv.id)!;
      store = new Store(reopen());
      const storedSummary = store.list(() => false).find((c) => c.id === conv.id)!;
      return [liveSummary.reviewUndone, storedSummary.reviewUndone];
    };
    add({ ...agentMsg, id: 'reply' });
    add(note('review', { type: 'text', text: 'Waits for your review.', handBack: 'task-review', undone: 2 }));
    expect(listed()).toEqual([2, 2]);
    // Kept with the note.
    expect(store.get(conv.id)!.messages.at(-1)!.parts).toEqual([
      { type: 'text', text: 'Waits for your review.', handBack: 'task-review', undone: 2 },
    ]);
    // Approved: the note says so, and nothing waits.
    const approved = note('review', { type: 'text', text: 'You approved it.', approved: true });
    store.get(conv.id)!.messages.splice(-1, 1, approved);
    store.saveMessage(conv.id, approved, true);
    expect(listed()).toEqual([undefined, undefined]);
    expect(store.get(conv.id)!.messages.at(-1)!.parts).toEqual([{ type: 'text', text: 'You approved it.', approved: true }]);
    // A count on another hand-back, or one that is not a count: none.
    add(note('limit', { type: 'text', text: 'Back to you.', handBack: 'relay', undone: 3 }));
    expect(listed()).toEqual([undefined, undefined]);
    add({ ...agentMsg, id: 'later' });
    add(note('odd', { type: 'text', text: 'Waits.', handBack: 'task-review', undone: 1.5 }));
    expect(listed()).toEqual([undefined, undefined]);
  });

  it('lists a conversation Relay handed back at one of its limits as needing the user, from memory and after a restart, until a message or a reply', () => {
    // Each step on the latest store: reopening the database closes the one before.
    let store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    const add = (id: string, m: ChatMessage) => {
      store.get(id)!.messages.push(m);
      store.saveMessage(id, m, true);
    };
    const note = (id: string, text: string, handBack?: string): ChatMessage => ({
      id,
      author: { kind: 'system' },
      createdAt: 1,
      parts: [{ type: 'text', text, ...(handBack ? { handBack: handBack as 'relay' } : {}) }],
      status: 'done',
    });
    /** Its summary from memory, then read again from the database (as after a restart). */
    const listed = (id = conv.id) => {
      const liveSummary = store.list(() => false).find((c) => c.id === id)!;
      store = new Store(reopen());
      const storedSummary = store.list(() => false).find((c) => c.id === id)!;
      return [
        [liveSummary.handedBack, liveSummary.handBackReason],
        [storedSummary.handedBack, storedSummary.handBackReason],
      ];
    };
    add(conv.id, { ...agentMsg, id: 'reply', parts: [{ type: 'text', text: '@Bob over to you.' }] });
    add(conv.id, note('limit', 'Reached the relay limit (8 hand-offs); back to you.', 'relay'));
    expect(listed()).toEqual([
      [true, 'relay'],
      [true, 'relay'],
    ]);
    // Kept with the note, which nothing else shows.
    expect(store.get(conv.id)!.messages.at(-1)!.parts).toEqual([
      { type: 'text', text: 'Reached the relay limit (8 hand-offs); back to you.', handBack: 'relay' },
    ]);
    // Another note of Relay's after it (the lead agent's review): still.
    add(conv.id, note('review', 'The lead member reviewed the replies.'));
    expect(listed()).toEqual([
      [true, 'relay'],
      [true, 'relay'],
    ]);
    // A newer hand-back note with multiple handBack parts (including an unknown reason before a valid one):
    // the latest note's first valid part wins, live and stored alike, and a later unknown-reason note keeps it.
    add(conv.id, {
      id: 'later-limit',
      author: { kind: 'system' },
      createdAt: 2,
      parts: [
        { type: 'text', text: 'unknown', handBack: 'rounds' as 'relay' },
        { type: 'text', text: 'task wakes', handBack: 'task-wakes' },
        { type: 'text', text: 'relay', handBack: 'relay' },
      ],
      status: 'done',
    });
    add(conv.id, note('later-unknown', 'Stopped at a limit this server does not know.', 'rounds'));
    expect(listed()).toEqual([
      [true, 'task-wakes'],
      [true, 'task-wakes'],
    ]);
    // A reason a newer Harness Relay wrote, which this one does not know: an ordinary note, in memory and in the database alike.
    const other = { ...sampleConversation(), id: 'other' };
    store.create(other);
    add(other.id, { ...agentMsg, id: 'other-reply' });
    add(other.id, note('unknown', 'Stopped at a limit this server does not know.', 'rounds'));
    expect(listed(other.id)).toEqual([
      [undefined, undefined],
      [undefined, undefined],
    ]);
    expect(store.get(other.id)!.messages.at(-1)!.parts).toEqual([{ type: 'text', text: 'Stopped at a limit this server does not know.' }]);
    // The user's message after it: no longer.
    add(conv.id, { id: 'go-on', author: { kind: 'user' }, createdAt: 3, parts: [{ type: 'text', text: 'Go on' }], status: 'done' });
    expect(listed()).toEqual([
      [undefined, undefined],
      [undefined, undefined],
    ]);
    // A chat that holds nothing but Relay's notes: handed back all the same, in memory and in the database alike.
    const notes = { ...sampleConversation(), id: 'notes-only', messages: [] };
    store.create(notes);
    add(notes.id, note('first', 'Reached the relay limit (1 hand-offs); back to you.', 'relay'));
    add(notes.id, note('second', 'Stopped.'));
    expect(listed(notes.id)).toEqual([
      [true, 'relay'],
      [true, 'relay'],
    ]);
  });

  it('finds the schedules that are on and due, and forgets one that is removed or whose conversation is deleted', () => {
    const store = new Store(db);
    const a = { ...sampleConversation(), id: 'a', schedule: { ...schedule, nextRunAt: 200 } };
    const b = { ...sampleConversation(), id: 'b', schedule: { ...schedule, nextRunAt: 100 } };
    const off = { ...sampleConversation(), id: 'off', schedule: { ...schedule, enabled: false, nextRunAt: 50 } };
    for (const c of [a, b, off]) {
      store.create(c);
      store.saveSchedule(c);
    }
    expect(store.dueSchedules(99)).toEqual([]);
    expect(store.dueSchedules(300)).toEqual(['b', 'a']); // the most overdue first

    b.schedule = undefined as never;
    store.saveSchedule(b);
    expect(new Store(db).get('b')!.schedule).toBeUndefined();
    expect(store.list(() => false).find((c) => c.id === 'b')!.schedule).toBeUndefined();

    store.delete('a');
    expect(store.dueSchedules(300)).toEqual([]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM schedules').get()).toEqual({ n: 1 }); // only the one switched off
  });

  it("keeps what an automation that starts when something happens saw of its source, and where a message's event came from (schema 35)", () => {
    const store = new Store(db);
    const watch = { key: '["mail","work","INBOX"]', nextCheckAt: 200, checkedAt: 80, uidValidity: 7, lastUid: 42, held: 'busy' };
    const conv = {
      ...sampleConversation(),
      schedule: {
        ...schedule,
        repeat: { kind: 'event' as const, triggers: [{ source: 'mail' as const, account: 'work', folder: 'INBOX', from: 'carol' }] },
        nextRunAt: undefined,
        watches: [watch],
      },
    };
    delete (conv.schedule as { nextRunAt?: number }).nextRunAt;
    store.create(conv);
    store.saveSchedule(conv);
    // A new mail's message, and a webhook's.
    conv.messages.push(
      {
        id: 'm1',
        author: { kind: 'user' },
        createdAt: 1,
        parts: [{ type: 'text', text: 'new mail' }],
        status: 'done',
        scheduled: true,
        event: '{"source":"mail"}',
        eventSource: 'mail',
      },
      {
        id: 'm2',
        author: { kind: 'user' },
        createdAt: 2,
        parts: [{ type: 'text', text: 'hooked' }],
        status: 'done',
        scheduled: true,
        event: '{}',
      },
    );
    // What each other source found, read back as that source (never as the webhook's).
    for (const source of ['calendar', 'github', 'file'] as const)
      conv.messages.push({
        id: `m-${source}`,
        author: { kind: 'user' },
        createdAt: 3,
        parts: [{ type: 'text', text: source }],
        status: 'done',
        scheduled: true,
        event: `{"source":"${source}"}`,
        eventSource: source,
      });
    for (const m of conv.messages) store.saveMessage(conv.id, m, true);
    // A source this version does not know (written by a newer one) reads as the webhook's.
    db.prepare("UPDATE messages SET event_source = 'rss' WHERE id = 'm2'").run();
    const reopened = new Store(reopen());
    const back = reopened.get(conv.id)!;
    expect(back.schedule).toEqual(conv.schedule);
    expect(back.messages.map((m) => m.eventSource)).toEqual(['mail', undefined, 'calendar', 'github', 'file']);
    // Only an automation that watches something keeps a watch.
    back.schedule = { ...back.schedule!, repeat: { kind: 'daily', time: '09:00' } };
    reopened.saveSchedule(back);
    expect(new Store(reopen()).get(conv.id)!.schedule!.watches).toBeUndefined();
  });

  it("keeps a conversation's and a template's team checks, the result a message carries, and the latest result's baseline only (schema 36)", () => {
    const store = new Store(db);
    const checks = { protectedPaths: ['.env', 'secrets/'], commitPattern: '^feat' };
    const conv = { ...sampleConversation(), settings: { ...sampleConversation().settings, checks } };
    store.create(conv);
    const result = {
      status: 'failed' as const,
      when: 'run' as const,
      outcomes: [
        { rule: 'paths' as const, status: 'failed' as const, findings: [{ path: '.env', change: 'changed' as const, by: 'Builder' }] },
      ],
      replyIds: ['m2'],
      checkedAt: 5,
      durationMs: 3,
      skippedAt: 9,
    };
    const msg: ChatMessage = { id: 'c1', author: { kind: 'system' }, createdAt: 3, parts: [], status: 'done', checks: result };
    conv.messages.push(msg);
    store.saveMessage(conv.id, msg, true);
    store.saveChecksBaseline(conv.id, 'c1', { at: 1, patterns: ['.env'] });
    let back = new Store(reopen()).get(conv.id)!;
    expect(back.settings.checks).toEqual(checks);
    expect(back.messages[0]!.checks).toEqual(result);
    // Only the latest result's baseline is kept: a new one replaces it.
    const again = new Store(db);
    expect(again.checksBaseline(conv.id, 'c1')).toEqual({ at: 1, patterns: ['.env'] });
    again.saveChecksBaseline(conv.id, 'c2', { at: 2 });
    expect(again.checksBaseline(conv.id, 'c1')).toBeUndefined();
    expect(again.checksBaseline(conv.id, 'c2')).toEqual({ at: 2 });
    // An empty list stays a list (a template's is then not copied in); none is none.
    back.settings = { ...back.settings, checks: {} };
    again.saveMeta(back);
    back = new Store(reopen()).get(conv.id)!;
    expect(back.settings.checks).toEqual({});
    back.settings = { mode: 'relay', rounds: 1, maxHops: 6, permission: 'edit', cwd: '/tmp' };
    new Store(db).saveMeta(back);
    expect('checks' in new Store(reopen()).get(conv.id)!.settings).toBe(false);
    // A template keeps its list too.
    const preset: TeamPreset = {
      id: 'user-x',
      name: 'X',
      agents: conv.agents,
      settings: { mode: 'roundtable', rounds: 1, maxHops: 8, permission: 'edit', checks },
    };
    new Store(db).savePreset(preset);
    expect(new Store(reopen()).listPresets().find((p) => p.id === 'user-x')!.settings.checks).toEqual(checks);
    // Deleting the conversation takes its baseline with it.
    new Store(db).delete(conv.id);
    expect(new Store(db).checksBaseline(conv.id, 'c2')).toBeUndefined();
  });

  it('settles a team checks command a stopped server left running: it could not run, and the card can be checked again', () => {
    const store = new Store(db);
    const conv = sampleConversation();
    store.create(conv);
    const checks = {
      status: 'running' as const,
      when: 'run' as const,
      checkedAt: 1,
      outcomes: [
        { rule: 'paths' as const, status: 'passed' as const },
        { rule: 'command' as const, status: 'passed' as const, commandId: 'a', command: 'npm run lint' },
        { rule: 'command' as const, status: 'running' as const, commandId: 'b', command: 'npm test' },
      ],
    };
    const msg: ChatMessage = { id: 'c1', author: { kind: 'system' }, createdAt: 3, parts: [], status: 'done', checks };
    conv.messages.push(msg);
    store.saveMessage(conv.id, msg, true);
    const back = new Store(reopen()).get(conv.id)!.messages[0]!.checks!;
    expect(back.status).toBe('error');
    expect(back.outcomes[1]).toMatchObject({ status: 'passed' });
    expect(back.outcomes[2]).toMatchObject({ status: 'error', commandId: 'b', reason: expect.any(String) });
  });

  it('reads an automation saved when it waited for one thing as waiting for that one, and writes each trigger and what its checks keep', () => {
    const store = new Store(db);
    const inbox = { source: 'mail' as const, account: 'work', folder: 'INBOX' };
    const alerts = { ...inbox, folder: 'Alerts' };
    const csv = { source: 'file' as const, pattern: '*.csv' };
    const conv = { ...sampleConversation(), schedule: { ...schedule, repeat: { kind: 'event' as const, triggers: [inbox] } } };
    delete (conv.schedule as { nextRunAt?: number }).nextRunAt;
    store.create(conv);
    store.saveSchedule(conv);
    // As a version that waited for one thing wrote it: its trigger alone, and one watch.
    const one = { key: '["mail","work","INBOX"]', nextCheckAt: 200, lastUid: 42 };
    db.prepare('UPDATE schedules SET repeat = ?, watch = ? WHERE conversation_id = ?').run(
      JSON.stringify({ kind: 'event', trigger: inbox }),
      JSON.stringify(one),
      conv.id,
    );
    const old = new Store(reopen());
    const back = old.get(conv.id)!;
    expect(back.schedule).toMatchObject({ repeat: { kind: 'event', triggers: [inbox] }, watches: [one] });
    expect(old.list(() => false).find((c) => c.id === conv.id)!.schedule!.triggers).toEqual([inbox]);
    expect(old.mailWatches()).toEqual([{ conversationId: conv.id, trigger: inbox }]);
    expect(old.watchDue(199)).toEqual([]);
    expect(old.watchDue(200)).toEqual([conv.id]);
    // Saved again with more to wait for: written as a list, each trigger's state by its key, and the
    // first trigger also alone, as the version before reads it (as waiting for that one).
    const two = { key: '["mail","work","Alerts"]', nextCheckAt: 500, lastUid: 7, error: 'down' };
    back.schedule = { ...back.schedule!, repeat: { kind: 'event', triggers: [inbox, csv, alerts] }, watches: [one, two] };
    old.saveSchedule(back);
    const row = db.prepare('SELECT repeat, watch FROM schedules WHERE conversation_id = ?').get(conv.id) as {
      repeat: string;
      watch: string;
    };
    expect(JSON.parse(row.repeat)).toEqual({ kind: 'event', triggers: [inbox, csv, alerts], trigger: inbox });
    expect(JSON.parse(row.watch)).toEqual([one, two]);
    // In memory, and for browsers, `triggers` only.
    expect(back.schedule.repeat).not.toHaveProperty('trigger');
    const again = new Store(reopen());
    expect(again.get(conv.id)!.schedule!.repeat).toEqual({ kind: 'event', triggers: [inbox, csv, alerts] });
    expect(again.get(conv.id)!.schedule!.watches).toEqual([one, two]);
    // Each mail trigger for IDLE; due when any trigger is (the file one, never checked, at once); a check failed.
    expect(again.mailWatches()).toEqual([
      { conversationId: conv.id, trigger: inbox },
      { conversationId: conv.id, trigger: alerts },
    ]);
    expect(again.watchDue(0)).toEqual([conv.id]);
    expect(again.list(() => false).find((c) => c.id === conv.id)!.schedule).toMatchObject({
      triggers: [inbox, csv, alerts],
      watchError: true,
    });
    // `triggers` is read first: the first one alone, as an older version wrote it beside them, is not another.
    db.prepare('UPDATE schedules SET repeat = ? WHERE conversation_id = ?').run(
      JSON.stringify({ kind: 'event', trigger: alerts, triggers: [inbox, csv] }),
      conv.id,
    );
    expect(new Store(reopen()).get(conv.id)!.schedule!.repeat).toEqual({ kind: 'event', triggers: [inbox, csv] });
    db.prepare('UPDATE schedules SET repeat = ? WHERE conversation_id = ?').run(
      JSON.stringify({ kind: 'event', triggers: [inbox, csv, alerts], trigger: inbox }),
      conv.id,
    );
    // What it keeps of a trigger it no longer waits for (or of one twice) is not read back.
    db.prepare('UPDATE schedules SET watch = ? WHERE conversation_id = ?').run(
      JSON.stringify([one, { ...one, lastUid: 1 }, { key: '["file","*.txt"]', nextCheckAt: 0 }, 'junk']),
      conv.id,
    );
    expect(new Store(reopen()).get(conv.id)!.schedule!.watches).toEqual([one]);
    // The inbox kept in another letter case (saved before the inbox was one folder in any case) is read
    // as INBOX, what its checks kept with it, and the same inbox twice as once; other folders keep theirs.
    db.prepare('UPDATE schedules SET repeat = ?, watch = ? WHERE conversation_id = ?').run(
      JSON.stringify({
        kind: 'event',
        triggers: [
          { ...inbox, folder: 'inbox' },
          { ...inbox, folder: 'Inbox' },
          { ...alerts, folder: 'alerts' },
        ],
      }),
      JSON.stringify([{ ...one, key: '["mail","work","inbox"]' }]),
      conv.id,
    );
    const cased = new Store(reopen());
    expect(cased.get(conv.id)!.schedule).toMatchObject({
      repeat: { kind: 'event', triggers: [inbox, { ...alerts, folder: 'alerts' }] },
      watches: [one],
    });
    expect(cased.mailWatches()).toEqual([
      { conversationId: conv.id, trigger: inbox },
      { conversationId: conv.id, trigger: { ...alerts, folder: 'alerts' } },
    ]);
    // One saved by an older version: its trigger alone, in another case.
    db.prepare('UPDATE schedules SET repeat = ?, watch = ? WHERE conversation_id = ?').run(
      JSON.stringify({ kind: 'event', trigger: { ...inbox, folder: 'inbox' } }),
      JSON.stringify({ ...one, key: '["mail","work","inbox"]' }),
      conv.id,
    );
    expect(new Store(reopen()).get(conv.id)!.schedule).toMatchObject({ repeat: { kind: 'event', triggers: [inbox] }, watches: [one] });
    // Waiting for nothing it can read: no schedule there, and never due nor listened for.
    db.prepare('UPDATE schedules SET repeat = ? WHERE conversation_id = ?').run(
      JSON.stringify({ kind: 'event', triggers: [{ source: 'rss' }] }),
      conv.id,
    );
    const unread = new Store(reopen());
    expect(unread.get(conv.id)!.schedule).toBeUndefined();
    expect(unread.watchDue(Number.MAX_SAFE_INTEGER)).toEqual([]);
    expect(unread.mailWatches()).toEqual([]);
  });

  it('keeps the skills a message was sent with and an automation sends its message with; none with only its command', () => {
    const store = new Store(db);
    const skills = [
      { name: 'alpha', source: 'library' as const, provider: 'claude' as const, agentId: 'a1', agentName: 'Quality' },
      { name: 'beta', source: 'cli' as const, provider: 'codex' as const, unused: true as const },
    ];
    const conv = { ...sampleConversation(), schedule: { ...schedule, text: '/alpha /beta go', skills } };
    store.create(conv);
    store.saveSchedule(conv);
    const sent: ChatMessage = { ...userMsg, id: 'q9', parts: [{ type: 'text', text: '/alpha /beta go', skills }] };
    conv.messages.push(sent);
    store.saveMessage(conv.id, sent, true);
    const reopened = new Store(reopen());
    const again = reopened.get(conv.id)!;
    expect(again.schedule!.skills).toEqual(skills);
    expect(again.messages.find((m) => m.id === 'q9')!.parts).toEqual(sent.parts);
    // Only its fixed command runs: it keeps no skill.
    conv.schedule = { ...conv.schedule, command: 'c1', commandOnly: true };
    reopened.saveSchedule(conv);
    expect(new Store(reopen()).get(conv.id)!.schedule!.skills).toBeUndefined();
  });

  it('keeps whether a schedule opens a new chat each time, and the chat it last opened', () => {
    const store = new Store(db);
    const conv = { ...sampleConversation(), schedule: { ...schedule, newChat: true, lastResult: 'sent' as const, lastChatId: 'chat-9' } };
    delete (conv.schedule as { lastError?: string }).lastError;
    store.create(conv);
    store.saveSchedule(conv);
    expect(new Store(reopen()).get(conv.id)!.schedule).toEqual(conv.schedule);

    // Schedules from before schema version 14 send in their own conversation.
    restoreProjectSchema54();
    db.exec(`DROP TABLE project_attachments;
             ALTER TABLE conversations DROP COLUMN task_unshared; ALTER TABLE messages DROP COLUMN task_wake; ALTER TABLE conversation_groups DROP COLUMN task_root; ALTER TABLE conversation_groups DROP COLUMN task_plan; DROP TABLE task_cards; DROP TABLE task_messages; ALTER TABLE conversation_groups DROP COLUMN task_since; ALTER TABLE conversation_groups DROP COLUMN task_goal; ALTER TABLE conversations DROP COLUMN task_purpose; ALTER TABLE conversations DROP COLUMN task_purpose_by; ALTER TABLE conversations DROP COLUMN task_read_seq; ALTER TABLE conversations DROP COLUMN task_joined_seq; DROP TABLE suggestions; DROP TABLE cli_sessions; ALTER TABLE messages DROP COLUMN usage_question_id; ALTER TABLE messages DROP COLUMN auto_fix; ALTER TABLE provider_settings DROP COLUMN native_on; ALTER TABLE provider_accounts DROP COLUMN native_on; ALTER TABLE model_backends DROP COLUMN model_limits; ALTER TABLE conversations DROP COLUMN steer; ALTER TABLE messages DROP COLUMN steered; ALTER TABLE conversation_agents DROP COLUMN limits; ALTER TABLE preset_agents DROP COLUMN limits;
             ALTER TABLE schedules DROP COLUMN new_chat; ALTER TABLE schedules DROP COLUMN last_chat_id;
             DROP TABLE shares; ALTER TABLE conversations DROP COLUMN branch;
             DROP TABLE memories; DROP TABLE schedule_attachments; DROP TABLE task_requests; DROP TABLE push_subscriptions; DROP TABLE secrets; ALTER TABLE conversations DROP COLUMN lead_review; ALTER TABLE messages DROP COLUMN review; ALTER TABLE conversations DROP COLUMN pinned_at; DROP TABLE notifications; ALTER TABLE schedules DROP COLUMN goal; ALTER TABLE schedules DROP COLUMN tracking; ALTER TABLE schedules DROP COLUMN hook; ALTER TABLE schedules DROP COLUMN hook_hash; ALTER TABLE messages DROP COLUMN event; ALTER TABLE messages DROP COLUMN tracked; ALTER TABLE schedules DROP COLUMN watch; ALTER TABLE schedules DROP COLUMN command; ALTER TABLE schedules DROP COLUMN command_only; ALTER TABLE messages DROP COLUMN event_source; ALTER TABLE conversations DROP COLUMN checks; ALTER TABLE presets DROP COLUMN checks; ALTER TABLE messages DROP COLUMN checks; DROP TABLE check_baselines; DROP TABLE outbox; DROP TABLE auth_sessions; DROP TABLE auth_codes;
             DROP TABLE provider_accounts; ALTER TABLE provider_settings DROP COLUMN account_label;
             ALTER TABLE conversation_agents DROP COLUMN account; ALTER TABLE preset_agents DROP COLUMN account;
             ALTER TABLE agent_sessions DROP COLUMN account;
             ALTER TABLE conversations DROP COLUMN extra_cwds; ALTER TABLE messages DROP COLUMN more_changes;
             DROP TABLE model_backends; ALTER TABLE agent_sessions DROP COLUMN permission; ALTER TABLE agent_sessions DROP COLUMN by_cli; ALTER TABLE provider_settings DROP COLUMN sandbox_terminal;
             DROP TABLE deleted_endpoints; ALTER TABLE agent_sessions DROP COLUMN backend;
             PRAGMA user_version = 13;`);
    const migrated = new Store(reopen()).get(conv.id)!.schedule!;
    expect(migrated.newChat).toBe(false);
    expect(migrated.lastChatId).toBeUndefined();
  });

  it('migrates schema 75 (task_messages.from_permission), snapshots sender permission, preserves it on release, fails closed on NULL, and isolates newer agent messages after user wakes', () => {
    const store = new Store(db);
    store.createGroup({ id: 'g75', name: 'Schema 75' });
    store.setTaskGroup('g75', true, 'Verify from_permission');
    const mk = (id: string, title: string, permission: 'read-only' | 'edit' | 'full') => {
      const c = sampleConversation();
      c.id = id;
      c.title = title;
      c.settings.permission = permission;
      store.create(c);
      store.moveToGroup(id, 'g75');
      return c;
    };
    const fullSender = mk('s-full', 'Full sender', 'full');
    const editSender = mk('s-edit', 'Edit sender', 'edit');
    const roSender = mk('s-ro', 'RO sender', 'read-only');
    mk('recv-1', 'Receiver 1', 'full');
    mk('recv-2', 'Receiver 2', 'full');
    mk('recv-3', 'Receiver 3', 'full');

    // 1. Rewind to schema 74, insert a pre-migration row (no from_permission column), and re-run migration 75.
    db.exec(`${UNDO_SCHEMA_75}; PRAGMA user_version = 74;`);
    db.prepare(
      `INSERT INTO task_messages (id, group_id, from_conversation_id, from_title, from_name, to_conversation_id, to_title, text, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('legacy-existing', 'g75', fullSender.id, 'Full sender', 'Claude', 'recv-1', 'Receiver 1', 'Pre-migration from full sender', 100);
    db.prepare(
      `INSERT INTO task_messages (id, group_id, from_conversation_id, from_title, from_name, to_conversation_id, to_title, text, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('legacy-deleted', 'g75', 'deleted-conv', 'Deleted', 'Claude', 'recv-2', 'Receiver 2', 'Pre-migration from deleted sender', 101);

    const migrated = new Store(reopen());
    // Fail-closed: pre-migration NULL from_permission MUST be treated as read-only even if the sender currently has full permission.
    const wake1 = migrated.pendingTaskWake('recv-1')!;
    expect(wake1.senderPermissions).toEqual(['read-only']);
    expect(wake1.lowestSenderPermission).toBe('read-only');
    // Fail-closed for deleted sender too.
    const wake2 = migrated.pendingTaskWake('recv-2')!;
    expect(wake2.senderPermissions).toEqual(['read-only']);
    expect(wake2.lowestSenderPermission).toBe('read-only');

    // 2. addTaskMessage snapshots sender permission; held release via sendOut preserves from_permission even after sender edits.
    const hold = migrated.holdSending(editSender.id);
    const heldMsg = migrated.addTaskMessage('g75', {
      from: { threadId: editSender.id, title: 'Edit sender', name: 'Claude' },
      to: { threadId: 'recv-3', title: 'Receiver 3' },
      text: 'Held edit message',
      held: true,
    });
    expect(heldMsg.fromPermission).toBe('edit');
    // Escalate sender before release: released message must keep snapshotted 'edit'.
    const curEdit = migrated.get(editSender.id)!;
    curEdit.settings.permission = 'full';
    migrated.saveMeta(curEdit);
    migrated.releaseSending(hold);
    migrated.releaseTaskMessages('g75', editSender.id);
    const wake3 = migrated.pendingTaskWake('recv-3')!;
    expect(wake3.senderPermissions).toEqual(['edit']);
    expect(wake3.lowestSenderPermission).toBe('edit');

    // 3. User board message U1 followed by newer read-only agent message M2: newerAgentPermissions captures M2 only.
    migrated.addTaskMessage('g75', { to: { threadId: 'recv-3', title: 'Receiver 3' }, text: 'User send U1' });
    const afterU1 = migrated.pendingTaskWake('recv-3')!;
    expect(afterU1.request).toBeDefined();
    expect(afterU1.newerAgentPermissions).toEqual([]);
    migrated.addTaskMessage('g75', {
      from: { threadId: roSender.id, title: 'RO sender', name: 'Claude' },
      to: { threadId: 'recv-3', title: 'Receiver 3' },
      text: 'Newer RO message M2',
    });
    const afterM2 = migrated.pendingTaskWake('recv-3')!;
    expect(afterM2.request).toBeDefined();
    expect(afterM2.senderPermissions).toEqual(['read-only', 'edit']);
    expect(afterM2.newerAgentPermissions).toEqual(['read-only']);
    expect(afterM2.lowestSenderPermission).toBe('read-only');
  });

  it('migrates schema 75 to 76 (task_cards.evidence, task_messages.handoff, conversation_agents.permission, preset_agents.permission)', () => {
    const store = new Store(db);
    store.createGroup({ id: 'g76', name: 'Schema 76' });
    store.setTaskGroup('g76', true, 'Verify schema 76');
    const conv = sampleConversation();
    conv.id = 'c76';
    store.create(conv);
    store.moveToGroup(conv.id, 'g76');
    store.savePreset({
      id: 'p76',
      name: 'Preset 76',
      agents: [{ id: 'pa1', name: 'Reviewer', provider: 'claude', role: 'review' }],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit' },
    });

    // Rewind to schema 75 and re-run migrations 76..77 cleanly.
    db.exec(`${UNDO_SCHEMA_76} PRAGMA user_version = 75;`);
    const migrated = new Store(reopen());
    const c = migrated.get('c76')!;
    c.agents[0]!.permission = 'read-only';
    migrated.saveMeta(c);
    expect(new Store(db).get('c76')!.agents[0]!.permission).toBe('read-only');

    const card = migrated.addTaskCard('g76', {
      title: 'Migrated card',
      status: 'done',
      threadId: 'c76',
      author: { kind: 'agent', name: 'Claude', threadId: 'c76' },
    })!;
    expect(card.evidence?.kind).toBe('self-reported');
    const msg = migrated.addTaskMessage('g76', {
      from: { threadId: 'c76', title: c.title, name: 'Claude' },
      fromPermission: 'read-only',
      text: 'Handoff',
      handoff: { owner: 'c76', artifact: 'abc123456789', artifactVerified: true, changedFiles: 2 },
    });
    expect(msg.handoff?.artifactVerified).toBe(true);
    expect(msg.fromPermission).toBe('read-only');
    // Preset permission column round-trips cleanly after schema 76 migration too.
    migrated.savePreset({
      id: 'p76',
      name: 'Preset 76',
      agents: [{ id: 'pa1', name: 'Reviewer', provider: 'claude', role: 'review', permission: 'read-only' }],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit' },
    });
    expect(migrated.listPresets().find((p) => p.id === 'p76')?.agents[0]?.permission).toBe('read-only');
  });

  it('upgrades cleanly from schema 76 to schema 77 preserving existing rows and enabling hierarchical budget storage', () => {
    const store = new Store(db);
    const group = { id: 'g-mig-77', name: 'Mig 77 Project' };
    store.createGroup(group);
    store.setTaskGroup(group.id, true, 'Keep running', Date.now());
    const conv = { ...sampleConversation(), id: 'c-mig-77', schedule: { ...schedule, text: 'daily check' } };
    store.create(conv);
    store.moveToGroup(conv.id, group.id);
    store.saveSchedule(conv);
    const reply: ChatMessage = {
      id: 'm-mig-77',
      author: { kind: 'agent', agentId: 'a1' },
      agentName: 'Builder',
      provider: 'claude',
      createdAt: Date.now(),
      status: 'done',
      parts: [{ type: 'text', text: 'before upgrade' }],
      meta: { costUsd: 0.42, inputTokens: 1000, outputTokens: 250 },
    };
    conv.messages.push(reply);
    store.saveMessage(conv.id, reply, true);

    // Rewind to schema 76 (removing migration 77 columns & index)
    db.exec(`${UNDO_SCHEMA_77} PRAGMA user_version = 76;`);
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(76);

    // Reopen to trigger migration 76 -> 77
    const upgraded = new Store(reopen());
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBeGreaterThanOrEqual(77);
    // Index exists
    const idx = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'messages_by_schedule'").get() as
      { name: string } | undefined;
    expect(idx?.name).toBe('messages_by_schedule');

    // Pre-existing data intact & usage queries work immediately
    const loaded = upgraded.get(conv.id)!;
    expect(loaded.budget).toBeUndefined();
    expect(loaded.schedule?.budget).toBeUndefined();
    expect(upgraded.getGroup(group.id)?.task?.budget).toBeUndefined();
    expect(upgraded.conversationUsage(conv.id)).toEqual({
      costUsd: 0.42,
      totalTokens: 1250,
      costReportedReplies: 1,
      costUnreportedReplies: 0,
      unmeteredReplies: 0,
    });

    // New budget columns & schedule_id round-trip cleanly after migration
    loaded.budget = { maxCostUsd: 2.5, maxTokens: 50_000 };
    upgraded.saveMeta(loaded);
    upgraded.setTaskGroup(group.id, true, 'Keep running', Date.now(), { budget: { maxCostUsd: 10 } });
    loaded.schedule = { ...loaded.schedule!, budget: { maxCostUsd: 1.5 } };
    upgraded.saveSchedule(loaded);
    const taggedReply: ChatMessage = {
      ...reply,
      id: 'm-mig-77-sched',
      scheduleId: loaded.schedule.id,
      meta: { costUsd: 0.25, inputTokens: 400, outputTokens: 100 },
    };
    loaded.messages.push(taggedReply);
    upgraded.saveMessage(loaded.id, taggedReply, true);

    const again = new Store(reopen());
    expect(again.get(conv.id)?.budget).toEqual({ maxCostUsd: 2.5, maxTokens: 50_000 });
    expect(again.getGroup(group.id)?.task?.budget).toEqual({ maxCostUsd: 10 });
    expect(again.get(conv.id)?.schedule?.budget).toEqual({ maxCostUsd: 1.5 });
    expect(again.scheduleUsage(loaded.schedule.id!)).toEqual({
      costUsd: 0.25,
      totalTokens: 500,
      costReportedReplies: 1,
      costUnreportedReplies: 0,
      unmeteredReplies: 0,
    });
  });

  it('upgrades cleanly from schema 77 to schema 78 and persists per-account defaultLimits across restarts', () => {
    const settings = new SettingsStore(db);
    settings.updateAccount('claude', '', { defaultModel: 'sonnet' });
    const extraId = settings.addAccount('claude', 'Work');
    settings.updateAccount('claude', extraId, { defaultModel: 'opus' });

    // Rewind to schema 77 (dropping migration 78 columns)
    db.exec(`${UNDO_SCHEMA_78} PRAGMA user_version = 77;`);
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(77);

    // Reopen to trigger migration 77 -> 78
    const upgraded = new SettingsStore(reopen());
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBeGreaterThanOrEqual(78);
    expect(upgraded.defaultModel('claude', '')).toBe('sonnet');
    expect(upgraded.defaultModel('claude', extraId)).toBe('opus');
    expect(upgraded.defaultLimits('claude', '')).toBeUndefined();
    expect(upgraded.defaultLimits('claude', extraId)).toBeUndefined();

    // Save defaultLimits on default account, extra account, and open agent (goose)
    upgraded.updateAccount('claude', '', { defaultLimits: { usd: 2.5 } });
    upgraded.updateAccount('claude', extraId, { defaultLimits: { usd: 10 } });
    upgraded.updateAccount('goose', '', { defaultLimits: { steps: 40 } });
    // Unsupported provider ignores defaultLimits cleanly
    upgraded.updateAccount('codex', '', { defaultLimits: { usd: 5 } });

    const reloaded = new SettingsStore(reopen());
    expect(reloaded.defaultLimits('claude', '')).toEqual({ usd: 2.5 });
    expect(reloaded.defaultLimits('claude', extraId)).toEqual({ usd: 10 });
    expect(reloaded.defaultLimits('goose', '')).toEqual({ steps: 40 });
    expect(reloaded.defaultLimits('codex', '')).toBeUndefined();

    const claudeView = reloaded.view().providers.find((p) => p.provider === 'claude')!;
    expect(claudeView.accounts[0]?.defaultLimits).toEqual({ usd: 2.5 });
    expect(claudeView.accounts[1]?.defaultLimits).toEqual({ usd: 10 });

    // Clearing defaultLimits with null persists cleanly
    reloaded.updateAccount('claude', '', { defaultLimits: null });
    const cleared = new SettingsStore(reopen());
    expect(cleared.defaultLimits('claude', '')).toBeUndefined();
    expect(cleared.defaultLimits('claude', extraId)).toEqual({ usd: 10 });
  });

  it('upgrades cleanly from schema 79 to schema 80 and defaults existing projects to leadReview off', () => {
    const store = new Store(db);
    store.createGroup({ id: 'pre80', name: 'Legacy Project' });
    store.setTaskGroup('pre80', true, 'Legacy goal', 1000, { permission: 'edit' });

    // Rewind to schema 79 (dropping migration 80 column).
    db.exec(`${UNDO_SCHEMA_80} PRAGMA user_version = 79;`);
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(79);

    // Reopen to trigger migration 79 -> 80.
    const upgraded = new Store(reopen());
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBeGreaterThanOrEqual(80);
    expect(upgraded.getGroup('pre80')?.task?.permission).toBe('edit');
    expect(upgraded.getGroup('pre80')?.task?.leadReview).toBeUndefined();
    expect(upgraded.taskBoard('pre80')?.leadReview).toBeUndefined();

    // New task_lead_review column round-trips cleanly after migration.
    upgraded.setTaskGroup('pre80', true, undefined, 2000, { leadReview: true });
    const reloaded = new Store(reopen());
    expect(reloaded.getGroup('pre80')?.task?.leadReview).toBe(true);
    expect(reloaded.taskBoard('pre80')?.leadReview).toBe(true);
  });

  it('upgrades cleanly from schema 80 to schema 81 and persists taskRole across restarts', () => {
    const store = new Store(db);
    store.createGroup({ id: 'pre81', name: 'Discovery Project' });
    store.setTaskGroup('pre81', true, 'Initial idea', 1000);
    store.create({
      id: 'c-pre81',
      title: 'Existing chat',
      createdAt: 1000,
      updatedAt: 1000,
      agents: [],
      messages: [],
      agentState: {},
      worktrees: {},
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', cwd: dir },
    });
    store.moveToGroup('c-pre81', 'pre81');

    // Rewind to schema 80 (dropping migration 81 column).
    db.exec(`${UNDO_SCHEMA_81} PRAGMA user_version = 80;`);
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(80);

    // Reopen to trigger migration 80 -> 81.
    const upgraded = new Store(reopen());
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBeGreaterThanOrEqual(81);
    expect(upgraded.get('c-pre81')?.taskRole).toBeUndefined();

    // New task_role column round-trips cleanly after migration.
    upgraded.setTaskRole('c-pre81', 'discovery');
    const reloaded = new Store(reopen());
    expect(reloaded.get('c-pre81')?.taskRole).toBe('discovery');
    expect(reloaded.taskThreads('pre81')[0]?.role).toBe('discovery');
  });

  it('migrates schema 81 to 82 and persists conversation_agents.follows_lead and discoveryIds()', () => {
    const store = new Store(db);
    store.createGroup({ id: 'pre82', name: 'Pre82 Project' });
    store.setTaskGroup('pre82', true, 'Clarify goal', 1000);
    store.create({
      id: 'c-pre82',
      title: 'Discovery',
      createdAt: 1000,
      updatedAt: 1000,
      agents: [{ id: 'a1', name: 'Lead', provider: 'claude', role: 'Lead role' }],
      messages: [],
      agentState: {},
      worktrees: {},
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', cwd: dir },
      taskRole: 'discovery',
    });
    store.moveToGroup('c-pre82', 'pre82');
    store.setTaskRole('c-pre82', 'discovery');

    db.exec(`${UNDO_SCHEMA_82} PRAGMA user_version = 81;`);
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(81);

    const upgraded = new Store(reopen());
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBeGreaterThanOrEqual(82);
    expect(upgraded.get('c-pre82')?.agents[0]?.followsLead).toBeUndefined();
    expect(upgraded.discoveryIds()).toEqual(['c-pre82']);

    const conv = upgraded.get('c-pre82')!;
    conv.agents = [{ ...conv.agents[0]!, followsLead: true }];
    upgraded.saveMeta(conv);
    const reloadedTrue = new Store(reopen());
    expect(reloadedTrue.get('c-pre82')?.agents[0]?.followsLead).toBe(true);

    const conv2 = reloadedTrue.get('c-pre82')!;
    conv2.agents = [{ ...conv2.agents[0]!, followsLead: false }];
    reloadedTrue.saveMeta(conv2);
    expect(new Store(reopen()).get('c-pre82')?.agents[0]?.followsLead).toBe(false);
  });

  it('migrates schema 82 to 83 and preserves unattended provenance on task_messages across sendOut() and pendingTaskWake()', () => {
    const store = new Store(db);
    store.createGroup({ id: 'p83', name: 'Pre83 Project' });
    store.setTaskGroup('p83', true, 'Goal', 1000);
    const makeConv = (id: string, title: string): Conversation => ({
      id,
      title,
      createdAt: 1000,
      updatedAt: 1000,
      agents: [{ id: 'a1', name: 'Alice', provider: 'claude', role: '' }],
      messages: [],
      agentState: {},
      worktrees: {},
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit', cwd: dir },
    });
    store.create(makeConv('src83', 'Source'));
    store.create(makeConv('dst83', 'Target'));
    store.moveToGroup('src83', 'p83');
    store.moveToGroup('dst83', 'p83');

    db.exec(`${UNDO_SCHEMA_83} PRAGMA user_version = 82;`);
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(82);

    const upgraded = new Store(reopen());
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBeGreaterThanOrEqual(83);

    const hold = upgraded.holdSending('src83');
    const sent = upgraded.addTaskMessage('p83', {
      from: { threadId: 'src83', title: 'Source', name: 'Alice' },
      fromPermission: 'edit',
      fromUnattended: 'sched-src',
      fromRefuseApprovals: true,
      to: { threadId: 'dst83', title: 'Target' },
      text: 'Hello from unattended run',
    });
    expect(sent.fromUnattended).toBe('sched-src');
    expect(sent.fromRefuseApprovals).toBe(true);
    expect(upgraded.pendingTaskWake('dst83')).toBeUndefined();

    const released = upgraded.releaseSending(hold);
    expect(released).toEqual(['dst83']);

    const reloaded = new Store(reopen());
    const pending = reloaded.pendingTaskWake('dst83');
    expect(pending).toMatchObject({
      senderPermissions: ['edit'],
      unattended: 'sched-src',
      refuseApprovals: true,
    });
  });

  it('migrates schema 83 to 84 and persists messages.autonomous, schedules.consecutive_failures, schedules.idle_runs, and autonomousUsage()', () => {
    const store = new Store(db);
    const conv: Conversation = {
      id: 'c84',
      title: 'Schema 84 Chat',
      createdAt: 1000,
      updatedAt: 1000,
      agents: [{ id: 'a1', name: 'Alice', provider: 'claude', role: '' }],
      messages: [],
      agentState: {},
      worktrees: {},
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', cwd: dir },
    };
    store.create(conv);

    db.exec(`${UNDO_SCHEMA_84} PRAGMA user_version = 83;`);
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(83);

    const upgraded = new Store(reopen());
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBeGreaterThanOrEqual(84);

    const live = upgraded.get('c84')!;
    live.schedule = {
      text: 'digest',
      repeat: { kind: 'daily', time: '09:00' },
      timeZone: 'UTC',
      lang: 'en',
      enabled: true,
      approvals: 'deny',
      missed: 'skip',
      newChat: false,
      updatedAt: 1000,
      consecutiveFailures: 3,
      idleRuns: 9,
    };
    upgraded.saveSchedule(live);
    const now = 10_000_000;
    const autoMsg: ChatMessage = {
      id: 'm-auto',
      author: { kind: 'agent', agentId: 'a1' },
      agentName: 'Alice',
      provider: 'claude',
      createdAt: now - 1000,
      status: 'done',
      parts: [{ type: 'text', text: 'auto' }],
      meta: { costUsd: 1.25 },
      autonomous: true,
    };
    const humanMsg: ChatMessage = {
      id: 'm-human',
      author: { kind: 'agent', agentId: 'a1' },
      agentName: 'Alice',
      provider: 'claude',
      createdAt: now - 500,
      status: 'done',
      parts: [{ type: 'text', text: 'human' }],
      meta: { costUsd: 50 },
    };
    const unmeteredAutoMsg: ChatMessage = {
      id: 'm-unmetered',
      author: { kind: 'agent', agentId: 'a1' },
      agentName: 'Alice',
      provider: 'claude',
      createdAt: now - 200,
      status: 'done',
      parts: [{ type: 'text', text: 'ollama' }],
      autonomous: true,
    };
    live.messages.push(autoMsg, humanMsg, unmeteredAutoMsg);
    upgraded.saveMessage(live.id, autoMsg, true);
    upgraded.saveMessage(live.id, humanMsg, true);
    upgraded.saveMessage(live.id, unmeteredAutoMsg, true);

    const reloaded = new Store(reopen());
    const c = reloaded.get('c84')!;
    expect(c.schedule?.consecutiveFailures).toBe(3);
    expect(c.schedule?.idleRuns).toBe(9);
    expect(c.messages.find((m) => m.id === 'm-auto')?.autonomous).toBe(true);
    expect(c.messages.find((m) => m.id === 'm-human')?.autonomous).toBeUndefined();
    expect(reloaded.autonomousUsage('c84', now - 86_400_000)).toEqual({
      costUsd: 1.25,
      totalTokens: 0,
      costReportedReplies: 1,
      costUnreportedReplies: 1,
      unmeteredReplies: 1,
    });
  });

  it('migrates schema 84 to 85 and persists task_openings.last_error and failed_at', () => {
    const store = new Store(db);
    store.createGroup({ id: 'g85', name: 'Schema 85 Project' });
    store.setTaskGroup('g85', true, 'Ship v85');
    const conv: Conversation = {
      id: 'c85',
      title: 'Schema 85 Task',
      createdAt: 1000,
      updatedAt: 1000,
      agents: [{ id: 'a1', name: 'Alice', provider: 'claude', role: '' }],
      messages: [],
      agentState: {},
      worktrees: {},
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', cwd: dir },
    };
    store.create(conv);
    store.moveToGroup('c85', 'g85');
    store.holdTaskOpening('g85', 'c85', 'Start downstream work', true, 'en');

    db.exec(`${UNDO_SCHEMA_85} PRAGMA user_version = 84;`);
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(84);

    const upgraded = new Store(reopen());
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBeGreaterThanOrEqual(85);
    expect(upgraded.taskOpening('c85')).toEqual({
      convId: 'c85',
      groupId: 'g85',
      message: 'Start downstream work',
      suggested: true,
      lang: 'en',
    });

    upgraded.recordTaskOpeningError('c85', 'budget exceeded', 12345);
    const reloaded = new Store(reopen());
    expect(reloaded.taskOpening('c85')).toMatchObject({
      lastError: 'budget exceeded',
      failedAt: 12345,
    });
    expect(reloaded.taskThreads('g85')[0]).toMatchObject({
      id: 'c85',
      held: true,
      openingError: 'budget exceeded',
    });

    reloaded.clearTaskOpeningError('c85');
    expect(reloaded.taskOpening('c85')?.lastError).toBeUndefined();
    expect(reloaded.taskOpening('c85')?.failedAt).toBeUndefined();
  });

  it('migrates schema 85 to 86 and durably taints dependent task_openings with unattended provenance', () => {
    const s = new Store(db);
    s.createGroup({ id: 'g86', name: 'Proj 86' });
    s.setTaskGroup('g86', true, 'Goal', Date.now());
    const mk = (id: string): Conversation => ({
      id,
      title: id,
      createdAt: 1,
      updatedAt: 1,
      agents: [],
      messages: [],
      agentState: {},
      worktrees: {},
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'full', cwd: dir },
    });
    const dep = mk('dep86');
    const child = mk('child86');
    s.create(dep);
    s.create(child);
    s.moveToGroup(dep.id, 'g86');
    s.moveToGroup(child.id, 'g86');
    s.setTaskDepends(child.id, 'g86', [dep.id]);
    s.holdTaskOpening('g86', child.id, 'Start child', false, 'en');

    db.exec(`${UNDO_SCHEMA_86} PRAGMA user_version = 85;`);
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(85);
    const s2 = new Store(reopen());
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBeGreaterThanOrEqual(86);

    expect(s2.taskOpening(child.id)?.unattended).toBeUndefined();
    expect(s2.taskOpening(child.id)?.refuseApprovals).toBeUndefined();
    s2.taintTaskOpeningsDependingOn('g86', dep.id, { unattended: dep.id, refuseApprovals: false });
    expect(s2.taskOpening(child.id)).toMatchObject({ unattended: dep.id });
    expect(s2.taskOpening(child.id)?.refuseApprovals).toBeUndefined();
    // Second taint preserves earliest unattended_source while OR-ing refuse_approvals.
    s2.taintTaskOpeningsDependingOn('g86', dep.id, { unattended: 'other-sched', refuseApprovals: true });
    expect(s2.taskOpening(child.id)).toMatchObject({ unattended: dep.id, refuseApprovals: true });
    expect(s2.taskOpenings('g86')[0]).toMatchObject({ convId: child.id, unattended: dep.id, refuseApprovals: true });
  });

  it('migrates schema 86 to 87 and persists expect_reply, reply_cycle, and reply_resolved_at across sendOut() and pendingTaskWake()', () => {
    const s = new Store(db);
    s.createGroup({ id: 'g87', name: 'Proj 87' });
    s.setTaskGroup('g87', true, 'Goal', Date.now());
    const mk = (id: string): Conversation => ({
      id,
      title: id,
      createdAt: 1,
      updatedAt: 1,
      agents: [],
      messages: [],
      agentState: {},
      worktrees: {},
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit', cwd: dir },
    });
    const a = mk('a87');
    const b = mk('b87');
    s.create(a);
    s.create(b);
    s.moveToGroup(a.id, 'g87');
    s.moveToGroup(b.id, 'g87');

    db.exec(`${UNDO_SCHEMA_87} PRAGMA user_version = 86;`);
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(86);
    const s2 = new Store(reopen());
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBeGreaterThanOrEqual(87);

    // Held expect-reply message preserves expect_reply across releaseTaskMessages()/sendOut().
    s2.addTaskMessage('g87', {
      from: { threadId: a.id, title: a.title, name: 'Alice' },
      to: { threadId: b.id, title: b.title },
      text: 'Need spec',
      expectReply: true,
      held: true,
    });
    expect(s2.openReplyWaitGraph('g87').size).toBe(0);
    s2.releaseTaskMessages('g87', a.id);
    expect(s2.openReplyWaitGraph('g87')).toEqual(new Map([[a.id, [b.id]]]));
    expect(s2.openReplyExpectationsFor('g87')).toEqual(new Map([[b.id, [a.id]]]));

    // A user board message followed by a newer replyCycle agent message sets newerAgentReplyCycle = true (no piggybacking).
    s2.addTaskMessage('g87', { to: { threadId: a.id, title: a.title }, text: 'User nudge' }, 100);
    s2.addTaskMessage(
      'g87',
      {
        from: { threadId: b.id, title: b.title, name: 'Bob' },
        to: { threadId: a.id, title: a.title },
        text: 'Need you first',
        replyCycle: true,
      },
      200,
    );
    const pending = s2.pendingTaskWake(a.id);
    expect(pending?.replyCycle).toBe(true);
    expect(pending?.newerAgentReplyCycle).toBe(true);
    // Sending from b -> a also resolved a's open expectation on b.
    expect(s2.openReplyWaitGraph('g87').size).toBe(0);

    // Releasing multiple HELD_REVIEW expect-reply messages that would form a 3-node cycle breaks the cycle at release time.
    const c = mk('c87');
    s2.create(c);
    s2.moveToGroup(c.id, 'g87');
    s2.addTaskMessage('g87', {
      from: { threadId: a.id, title: a.title, name: 'Alice' },
      to: { threadId: b.id, title: b.title },
      text: 'A -> B',
      expectReply: true,
      held: true,
    });
    s2.addTaskMessage('g87', {
      from: { threadId: b.id, title: b.title, name: 'Bob' },
      to: { threadId: c.id, title: c.title },
      text: 'B -> C',
      expectReply: true,
      held: true,
    });
    s2.addTaskMessage('g87', {
      from: { threadId: c.id, title: c.title, name: 'Carol' },
      to: { threadId: a.id, title: a.title },
      text: 'C -> A',
      expectReply: true,
      held: true,
    });
    // resolveExpectRepliesFrom() must NOT touch HELD_REVIEW rows.
    s2.resolveExpectRepliesFrom('g87', a.id);
    s2.releaseTaskMessages('g87');
    const waitGraph = s2.openReplyWaitGraph('g87');
    expect(waitGraph.get(a.id)).toEqual([b.id]);
    expect(waitGraph.get(b.id)).toEqual([c.id]);
    expect(waitGraph.has(c.id)).toBe(false);
    expect(s2.pendingTaskWake(a.id)?.replyCycle).toBe(true);

    // Moving a thread out and back in does not resurrect stale wait-for edges from before re-entry.
    s2.moveToGroup(a.id, null);
    expect(s2.openReplyWaitGraph('g87').has(a.id)).toBe(false);
    s2.moveToGroup(a.id, 'g87');
    expect(s2.openReplyWaitGraph('g87').has(a.id)).toBe(false);

    // trimTaskHistory() retains unresolved expect_reply rows even past TASK_LIMITS.messagesKept.
    s2.addTaskMessage('g87', {
      from: { threadId: a.id, title: a.title, name: 'Alice' },
      to: { threadId: b.id, title: b.title },
      text: 'Important open request',
      expectReply: true,
    });
    for (let i = 0; i < 505; i++) {
      s2.addTaskMessage('g87', {
        from: { threadId: c.id, title: c.title, name: 'Carol' },
        text: `noise ${i}`,
      });
    }
    expect(s2.openReplyWaitGraph('g87').get(a.id)).toEqual([b.id]);
  });

  it('migrates schema 87 to 88 and creates custom_acp_harnesses', () => {
    const conv = sampleConversation();
    new Store(db).create(conv);

    db.exec(`${UNDO_SCHEMA_88} PRAGMA user_version = 87;`);
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'custom_acp_harnesses'").get()).toBeUndefined();

    const reopened = reopen();
    expect(Number((reopened.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBeGreaterThanOrEqual(88);
    expect(reopened.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'custom_acp_harnesses'").get()).toBeDefined();

    const settings = new SettingsStore(reopened);
    expect(settings.customAcp.list()).toEqual([]);
    expect(new Store(reopened).get(conv.id)?.title).toBe(conv.title);
  });

  it.each([0, 1])(
    'repairs missing custom_acp_harnesses when user_version is already latest+%i from an unreleased branch collision',
    (offset) => {
      const conv = sampleConversation();
      new Store(db).create(conv);
      const latestVersion = Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
      const version = latestVersion + offset;
      const expectedColumns = db.prepare("PRAGMA table_info('custom_acp_harnesses')").all();

      // Simulate an unreleased branch (e.g. labs-proactive) that bumped user_version to 88+ with its own tables
      // before PR #385 merged custom_acp_harnesses at schema version 88, plus a saved `acp:*` lead_agent that
      // triggers `this.customAcp.has(...)` during `SettingsStore` construction.
      db.exec(`
        DROP TABLE custom_acp_harnesses;
        CREATE TABLE unreleased_branch_items (id TEXT PRIMARY KEY, title TEXT NOT NULL);
        INSERT INTO unreleased_branch_items (id, title) VALUES ('pi-1', 'Keep me');
        INSERT OR REPLACE INTO app_settings (key, value) VALUES ('lead_agent', '{"provider":"acp:missing"}');
        PRAGMA user_version = ${version};
      `);
      expect(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'custom_acp_harnesses'").get()).toBeUndefined();

      const reopened = reopen();
      expect(Number((reopened.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(version);
      expect(reopened.prepare("PRAGMA table_info('custom_acp_harnesses')").all()).toEqual(expectedColumns);
      expect(reopened.prepare('SELECT id, title FROM unreleased_branch_items').all()).toEqual([{ id: 'pi-1', title: 'Keep me' }]);
      expect(new Store(reopened).get(conv.id)?.title).toBe(conv.title);

      // Startup callers (`new SettingsStore(db)` checking lead_agent and `settings.customAcp.list()`) and full CRUD work without ERR_SQLITE_ERROR.
      const settings = new SettingsStore(reopened);
      expect(settings.customAcp.list()).toEqual([]);
      expect(settings.customAcp.has('missing')).toBe(false);
      const saved = settings.customAcp.save({
        id: 'acme-acp',
        name: 'Acme ACP',
        bin: '/usr/local/bin/acme',
        args: ['--acp'],
        authMode: 'own',
        probe: {
          verdict: 'pass',
          checkedAt: 1000,
          checks: [],
          capabilities: {
            modes: [],
            models: [],
            efforts: [],
            sessionResume: false,
            loadSession: false,
            mcpHttp: false,
            imagePrompt: false,
            sandboxOk: true,
            modelVia: 'none',
          },
        },
        warningsAcknowledged: false,
        createdAt: 1000,
        updatedAt: 1000,
      });
      expect(saved.provider).toBe('acp:acme-acp');

      // Reopening a second time is idempotent and retains both custom_acp_harnesses and branch tables.
      const reopenedAgain = reopen();
      expect(Number((reopenedAgain.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(version);
      const settingsAgain = new SettingsStore(reopenedAgain);
      expect(settingsAgain.customAcp.list().map((h) => h.id)).toEqual(['acme-acp']);
      expect(settingsAgain.customAcp.get('acme-acp')?.name).toBe('Acme ACP');
      expect(settingsAgain.customAcp.remove('acme-acp')).toBe(true);
      expect(settingsAgain.customAcp.list()).toEqual([]);
      expect(reopenedAgain.prepare('SELECT id, title FROM unreleased_branch_items').all()).toEqual([{ id: 'pi-1', title: 'Keep me' }]);
    },
  );

  it('migrates schema 88 to 89 and creates project_brief_syntheses with persistence across restarts', () => {
    const store = new Store(db);
    store.createGroup({ id: 'g89', name: 'Proj 89' });
    store.setTaskGroup('g89', true, 'Goal');
    const conv = sampleConversation();
    store.create(conv);
    store.moveToGroup(conv.id, 'g89');

    db.exec(`${UNDO_SCHEMA_89} PRAGMA user_version = 88;`);
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'project_brief_syntheses'").get()).toBeUndefined();

    const reopened = reopen();
    expect(Number((reopened.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBeGreaterThanOrEqual(89);
    expect(reopened.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'project_brief_syntheses'").get()).toBeDefined();

    const migrated = new Store(reopened);
    migrated.setBriefSynthesis(conv.id, {
      version: 'v-89',
      groupId: 'g89',
      conversationId: conv.id,
      state: 'ready',
      draft: { goal: 'Refined goal', brief: '# Spec', summary: 'Ready' },
      at: 1234,
    });
    const again = new Store(reopen());
    expect(again.briefSynthesis(conv.id)).toMatchObject({
      version: 'v-89',
      groupId: 'g89',
      state: 'ready',
      draft: { goal: 'Refined goal', brief: '# Spec', summary: 'Ready' },
    });
  });

  it('migrates schema 89 to 90 and adds paused columns to provider_settings and custom_acp_harnesses', () => {
    const settings = new SettingsStore(db);
    settings.update('claude', { bin: '/custom/claude' });

    db.exec(`${UNDO_SCHEMA_90} PRAGMA user_version = 89;`);
    expect(db.prepare("SELECT 1 FROM pragma_table_info('provider_settings') WHERE name = 'paused'").get()).toBeUndefined();
    expect(db.prepare("SELECT 1 FROM pragma_table_info('custom_acp_harnesses') WHERE name = 'paused'").get()).toBeUndefined();

    const reopened = reopen();
    expect(Number((reopened.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBeGreaterThanOrEqual(90);
    expect(reopened.prepare("SELECT 1 FROM pragma_table_info('provider_settings') WHERE name = 'paused'").get()).toBeDefined();
    expect(reopened.prepare("SELECT 1 FROM pragma_table_info('custom_acp_harnesses') WHERE name = 'paused'").get()).toBeDefined();

    const migrated = new SettingsStore(reopened);
    expect(migrated.bin('claude')).toBe('/custom/claude');
    expect(migrated.isProviderPaused('claude')).toBe(false);
    migrated.update('claude', { paused: true });

    const again = new SettingsStore(reopen());
    expect(again.bin('claude')).toBe('/custom/claude');
    expect(again.isProviderPaused('claude')).toBe(true);
  });

  it('migrates schema 92 to 93 and persists Ask-the-Project threads with strict task isolation across restarts', () => {
    const store = new Store(db);
    store.createGroup({ id: 'g93', name: 'Ask93' });
    store.setTaskGroup('g93', true, 'Ship v2');

    db.exec(`${UNDO_SCHEMA_93} PRAGMA user_version = 92;`);
    expect(db.prepare("SELECT 1 FROM pragma_table_info('task_messages') WHERE name = 'to_lead'").get()).toBeUndefined();
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'project_ask_threads'").get()).toBeUndefined();

    const reopened = reopen();
    expect(Number((reopened.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBeGreaterThanOrEqual(93);
    expect(reopened.prepare("SELECT 1 FROM pragma_table_info('task_messages') WHERE name = 'to_lead'").get()).toBeDefined();
    expect(reopened.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'project_ask_threads'").get()).toBeDefined();
    expect(reopened.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'project_ask_messages'").get()).toBeDefined();

    const migrated = new Store(reopened);
    const created = migrated.createProjectAsk('g93', { question: 'Status?', leadProvider: 'claude', leadName: 'Claude Code' });
    migrated.finishProjectAskMessage('g93', created.thread.id, created.agentMessageId, {
      status: 'done',
      text: 'All on track.',
      suggestedAdjustment: { reason: 'Add QA task', request: 'Add a QA verification task' },
    });

    const again = new Store(reopen());
    const loaded = again.projectAskThread('g93', created.thread.id);
    expect(loaded?.messages).toHaveLength(2);
    expect(loaded?.messages[1]?.text).toBe('All on track.');
    expect(loaded?.messages[1]?.suggestedAdjustment).toEqual({ reason: 'Add QA task', request: 'Add a QA verification task' });
    const msgs = again.taskMessages('g93', 'all');
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.toLead).toBe(true);
    expect(msgs[0]?.ask?.status).toBe('done');

    // SQLite CHECK constraint rejects invalid `to_lead = 1` combinations with `to_user = 1` or `to_conversation_id`.
    expect(() =>
      db
        .prepare(`INSERT INTO task_messages (id, group_id, to_user, to_lead, text, created_at) VALUES ('bad1', 'g93', 1, 1, 'bad', 1)`)
        .run(),
    ).toThrow();
    expect(() =>
      db
        .prepare(
          `INSERT INTO task_messages (id, group_id, to_conversation_id, to_user, to_lead, text, created_at) VALUES ('bad2', 'g93', 'c1', 0, 1, 'bad', 1)`,
        )
        .run(),
    ).toThrow();

    // `recoverTaskPlans()` updates only actually-streaming threads and does NOT bump historical interrupted threads on later restarts.
    const oldInterrupted = again.createProjectAsk('g93', {
      question: 'Interrupted once',
      leadProvider: 'claude',
      leadName: 'Claude Code',
      now: 1000,
    });
    again.recoverTaskPlans();
    const afterFirstRecover = again.projectAskThread('g93', oldInterrupted.thread.id)!;
    expect(afterFirstRecover.messages[1]?.status).toBe('error');
    const firstUpdatedAt = afterFirstRecover.updatedAt;
    // Pin updated_at back in time to verify a second restart with no streaming rows leaves it untouched.
    db.prepare('UPDATE project_ask_threads SET updated_at = 2000 WHERE id = ?').run(oldInterrupted.thread.id);
    again.recoverTaskPlans();
    expect(again.projectAskThread('g93', oldInterrupted.thread.id)!.updatedAt).toBe(2000);
    expect(firstUpdatedAt).toBeGreaterThanOrEqual(1000);

    // `trimTaskHistory()` protects active streaming asks past `messagesKept` (500) and prunes finished orphaned asks.
    const finishedOld = again.createProjectAsk('g93', { question: 'Old finished ask', leadProvider: 'claude', leadName: 'Claude Code' });
    again.finishProjectAskMessage('g93', finishedOld.thread.id, finishedOld.agentMessageId, { status: 'done', text: 'Done.' });
    const streamingOld = again.createProjectAsk('g93', {
      question: 'Still streaming ask',
      leadProvider: 'claude',
      leadName: 'Claude Code',
    });
    for (let i = 0; i < 505; i++) again.addTaskMessage('g93', { text: `Flood ${i}` });
    expect(again.projectAskThread('g93', finishedOld.thread.id)).toBeUndefined();
    expect(again.projectAskThread('g93', streamingOld.thread.id)).toBeDefined();

    // Deleting the group cascades `project_ask_threads` and `project_ask_messages`.
    again.deleteGroup('g93');
    expect(db.prepare('SELECT COUNT(*) AS n FROM project_ask_threads WHERE group_id = ?').get('g93')).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM project_ask_messages WHERE group_id = ?').get('g93')).toEqual({ n: 0 });
  });

  it('migrates schema 93 to 94 adding messages.compaction without disturbing pre-existing rows', () => {
    db.exec(`${UNDO_SCHEMA_94} PRAGMA user_version = 93;`);
    const beforeCols = (db.prepare('PRAGMA table_info(messages)').all() as { name: string }[]).map((c) => c.name);
    expect(beforeCols).not.toContain('compaction');

    db.prepare(
      `INSERT INTO conversations (id, title, created_at, updated_at, mode, rounds, max_hops, cwd, permission) VALUES ('c93', 'Old chat', 100, 100, 'roundtable', 1, 4, '/tmp', 'read-only')`,
    ).run();
    db.prepare(
      `INSERT INTO messages (id, conversation_id, seq, author_kind, agent_id, agent_name, provider, created_at, status, passed, input_tokens, output_tokens)
       VALUES ('m_old', 'c93', 0, 'agent', 'a1', 'Claude', 'claude', 100, 'done', 0, 500, 50)`,
    ).run();

    const upgraded = new Store(reopen());
    const afterCols = (db.prepare('PRAGMA table_info(messages)').all() as { name: string }[]).map((c) => c.name);
    expect(afterCols).toContain('compaction');
    const oldConv = upgraded.get('c93')!;
    expect(oldConv.messages[0]!.meta?.inputTokens).toBe(500);
    expect(oldConv.messages[0]!.meta?.compaction).toBeUndefined();

    // New messages persist compaction metrics across database reopen.
    const compaction = {
      level: 'medium' as const,
      llmCalls: 3,
      compactedBlocks: 2,
      pointerHits: 1,
      savedChars: 6_000,
      requestSavedChars: 12_000,
      prefixStableTurns: 2,
      prefixDriftTurns: 0,
    };
    const nextMsg: ChatMessage = {
      id: 'm_new',
      author: { kind: 'agent', agentId: 'a1' },
      agentName: 'Claude',
      provider: 'claude',
      createdAt: 200,
      status: 'done',
      parts: [{ type: 'text', text: 'Compacted reply' }],
      meta: { round: 2, inputTokens: 1200, outputTokens: 80, compaction },
    };
    oldConv.messages.push(nextMsg);
    upgraded.saveMessage('c93', nextMsg, true);
    const reloaded = new Store(reopen()).get('c93')!;
    expect(reloaded.messages[1]!.meta?.compaction).toEqual(compaction);
  });

  it('repairs pre-merge harness-improvements-v2 databases at schema 102 and intermediate schema 97 without duplicate column errors', () => {
    // 1. Pre-merge DB at schema 102 (migrations 98..103 present, main's migration 97 missing, 104..105 not yet run).
    db.exec(`${UNDO_SCHEMA_104} ALTER TABLE project_ask_messages DROP COLUMN attachments_json; PRAGMA user_version = 102;`);
    const repaired102 = reopen();
    expect(Number((repaired102.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(116);
    const askCols = (repaired102.prepare("PRAGMA table_info('project_ask_messages')").all() as { name: string }[]).map((c) => c.name);
    expect(askCols).toContain('attachments_json');
    expect(askCols).toContain('resumes');
    expect(askCols).toContain('notices_json');
    const memCols = (repaired102.prepare("PRAGMA table_info('memories')").all() as { name: string }[]).map((c) => c.name);
    expect(memCols).toContain('kind');

    // 2. Intermediate pre-merge DB at schema 97 (only migration 98 applied, 97 & 99..105 missing).
    repaired102.exec(`${UNDO_SCHEMA_99} ALTER TABLE project_ask_messages DROP COLUMN attachments_json; PRAGMA user_version = 97;`);
    const repaired97 = reopen();
    expect(Number((repaired97.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(116);
    const askCols2 = (repaired97.prepare("PRAGMA table_info('project_ask_messages')").all() as { name: string }[]).map((c) => c.name);
    expect(askCols2).toContain('attachments_json');
    expect(askCols2).toContain('notices_json');
    const memCols2 = (repaired97.prepare("PRAGMA table_info('memories')").all() as { name: string }[]).map((c) => c.name);
    expect(memCols2).toContain('kind');
  });

  it('migrates schema 103 to 104 adding resumes, lang, and notices_json columns to workspace_ask, project_ask, and side_follow_up messages', () => {
    db.exec(`${UNDO_SCHEMA_104} PRAGMA user_version = 103;`);
    const upgraded = reopen();
    expect(Number((upgraded.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(116);
    for (const table of ['workspace_ask_messages', 'project_ask_messages', 'side_follow_up_messages']) {
      const cols = (upgraded.prepare(`PRAGMA table_info('${table}')`).all() as { name: string }[]).map((c) => c.name);
      expect(cols, table).toEqual(expect.arrayContaining(['resumes', 'lang', 'notices_json']));
    }
  });

  it('migrates schema 104 to 105 adding conversation_groups.task_extra_roots and persisting extraRoots across restarts', () => {
    const store = new Store(db);
    store.createGroup({ id: 'g105', name: 'MultiFolderMig' });
    store.setTaskGroup('g105', true, 'Ship multi-folder', Date.now(), { root: '/tmp/primary' });
    db.exec(`${UNDO_SCHEMA_105} PRAGMA user_version = 104;`);
    const upgraded = reopen();
    expect(Number((upgraded.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(116);
    const cols = (upgraded.prepare("PRAGMA table_info('conversation_groups')").all() as { name: string }[]).map((c) => c.name);
    expect(cols).toContain('task_extra_roots');
    const storeAfter = new Store(upgraded);
    expect(storeAfter.getGroup('g105')?.task?.root).toBe('/tmp/primary');
    expect(storeAfter.getGroup('g105')?.task?.extraRoots).toBeUndefined();
    storeAfter.updateProjectExtraRoots('g105', ['/tmp/extra-a', '/tmp/extra-b'], []);
    expect(storeAfter.getGroup('g105')?.task?.extraRoots).toEqual(['/tmp/extra-a', '/tmp/extra-b']);
    const reloaded = new Store(reopen());
    expect(reloaded.getGroup('g105')?.task?.extraRoots).toEqual(['/tmp/extra-a', '/tmp/extra-b']);
  });

  it('migrates schema 105 to 106 adding project share columns (kind, group_id, tasks) to shares and persisting project shares across restarts', () => {
    const store = new Store(db);
    store.createGroup({ id: 'g106', name: 'ShareProjMig' });
    store.setTaskGroup('g106', true, 'Share the project', Date.now());
    db.exec(`${UNDO_SCHEMA_106} PRAGMA user_version = 105;`);
    const upgraded = reopen();
    expect(Number((upgraded.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(116);
    const cols = (upgraded.prepare("PRAGMA table_info('shares')").all() as { name: string }[]).map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(['kind', 'group_id', 'tasks']));
    const storeAfter = new Store(upgraded);
    storeAfter.addShare({
      id: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
      kind: 'project',
      conversationId: 'g106',
      groupId: 'g106',
      title: 'ShareProjMig',
      url: 'https://share.harnessrelay.app/alice/a1b2c3d4e5f60718293a4b5c6d7e8f90',
      gistUrl: 'https://gist.github.com/alice/a1b2c3d4e5f60718293a4b5c6d7e8f90',
      createdAt: 1000,
      tasks: 3,
    });
    const reloaded = new Store(reopen()).getShare('a1b2c3d4e5f60718293a4b5c6d7e8f90');
    expect(reloaded).toMatchObject({ kind: 'project', groupId: 'g106', tasks: 3 });
    expect(reloaded?.groupGone).toBeUndefined();
  });

  it('migrates schema 106 to 107 adding sidebar pin and ordering columns and backfilling pin_position and task_position', () => {
    const store = new Store(db);
    store.create({ ...sampleConversation(), id: 'c_old_pin', title: 'OldPin', updatedAt: 100 });
    store.create({ ...sampleConversation(), id: 'c_new_pin', title: 'NewPin', updatedAt: 200 });
    store.create({ ...sampleConversation(), id: 'c_unpinned', title: 'Unpinned', updatedAt: 300 });
    db.prepare('UPDATE conversations SET pinned_at = ? WHERE id = ?').run(1000, 'c_old_pin');
    db.prepare('UPDATE conversations SET pinned_at = ? WHERE id = ?').run(2000, 'c_new_pin');
    store.createGroup({ id: 'p_old', name: 'OldProj' });
    store.createGroup({ id: 'p_new', name: 'NewProj' });
    store.createGroup({ id: 'g_plain', name: 'PlainGrp' });
    store.setTaskGroup('p_old', true, 'Old goal', 1000);
    store.setTaskGroup('p_new', true, 'New goal', 2000);

    db.exec(`${UNDO_SCHEMA_107} PRAGMA user_version = 106;`);
    const upgraded = reopen();
    expect(Number((upgraded.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(116);
    const groupCols = (upgraded.prepare("PRAGMA table_info('conversation_groups')").all() as { name: string }[]).map((c) => c.name);
    expect(groupCols).toEqual(expect.arrayContaining(['pinned_at', 'pin_position', 'task_position']));
    const convCols = (upgraded.prepare("PRAGMA table_info('conversations')").all() as { name: string }[]).map((c) => c.name);
    expect(convCols).toEqual(expect.arrayContaining(['pin_position', 'sort_order']));

    const storeAfter = new Store(upgraded);
    const list = storeAfter.list(() => false);
    const newPin = list.find((c) => c.id === 'c_new_pin');
    const oldPin = list.find((c) => c.id === 'c_old_pin');
    const unpinned = list.find((c) => c.id === 'c_unpinned');
    expect(newPin?.pinPosition).toBe(0);
    expect(oldPin?.pinPosition).toBe(1);
    expect(unpinned?.pinPosition).toBeUndefined();

    // Projects backfilled by task_since DESC (p_new before p_old), plain group unaffected.
    const groups = storeAfter.listGroups();
    expect(groups.filter((g) => g.task).map((g) => g.id)).toEqual(['p_new', 'p_old']);
    expect(groups.filter((g) => !g.task).map((g) => g.id)).toEqual(['g_plain']);
    const taskPositions = upgraded.prepare('SELECT id, task_position FROM conversation_groups ORDER BY id').all() as {
      id: string;
      task_position: number | null;
    }[];
    expect(taskPositions).toEqual([
      { id: 'g_plain', task_position: null },
      { id: 'p_new', task_position: 0 },
      { id: 'p_old', task_position: 1 },
    ]);
  });

  it('migrates schema 107 to 108 adding project_ledger.shared, project_links, and project_relays across restarts', () => {
    const store = new Store(db);
    store.createGroup({ id: 'g108a', name: 'ApiProj' });
    store.createGroup({ id: 'g108b', name: 'WebProj' });
    store.setTaskGroup('g108a', true, 'API', Date.now());
    store.setTaskGroup('g108b', true, 'Web', Date.now());
    db.exec(`${UNDO_SCHEMA_108} PRAGMA user_version = 107;`);
    const upgraded = reopen();
    expect(Number((upgraded.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(116);
    const ledgerCols = (upgraded.prepare("PRAGMA table_info('project_ledger')").all() as { name: string }[]).map((c) => c.name);
    expect(ledgerCols).toContain('shared');
    const storeAfter = new Store(upgraded);
    storeAfter.saveProjectLink({
      id: 'plk_mig108',
      fromGroupId: 'g108b',
      toGroupId: 'g108a',
      relation: 'depends-on',
      note: 'Web uses API',
      createdAt: 1000,
      updatedAt: 1000,
    });
    storeAfter.saveProjectLedgerEntry({
      id: 'pl_mig108',
      groupId: 'g108a',
      category: 'decision',
      text: 'REST v2',
      state: 'active',
      shared: true,
      author: { kind: 'user' },
      createdAt: 1000,
      updatedAt: 1000,
    });
    const reloaded = new Store(reopen());
    expect(reloaded.projectLinks('g108b')).toHaveLength(1);
    expect(reloaded.sharedProjectLedger('g108a').map((e) => e.text)).toEqual(['REST v2']);
  });

  it('migrates schema 108 to 109 adding project_ask_messages.suggested_relays_json and persisting suggestedRelays across restarts', () => {
    const store = new Store(db);
    store.createGroup({ id: 'g109a', name: 'ApiProj109' });
    store.createGroup({ id: 'g109b', name: 'WebProj109' });
    store.setTaskGroup('g109a', true, 'API', 1000);
    store.setTaskGroup('g109b', true, 'Web', 2000);
    db.exec(`${UNDO_SCHEMA_109} PRAGMA user_version = 108;`);
    const upgraded = reopen();
    expect(Number((upgraded.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(116);
    const askCols = (upgraded.prepare("PRAGMA table_info('project_ask_messages')").all() as { name: string }[]).map((c) => c.name);
    expect(askCols).toContain('suggested_relays_json');
    const storeAfter = new Store(upgraded);
    const created = storeAfter.createProjectAsk('g109b', {
      question: 'Ask API to add timezone',
      leadProvider: 'claude',
      leadName: 'Claude',
      now: 3000,
    });
    expect(
      storeAfter.finishProjectAskMessage(
        'g109b',
        created.thread.id,
        created.agentMessageId,
        {
          status: 'done',
          text: 'Ready to send a cross-project request.',
          suggestedRelays: [
            {
              targetGroupId: 'g109a',
              targetGroupName: 'ApiProj109',
              intent: 'request',
              reason: 'API owns invoices endpoint',
              message: 'Please add timezone param',
            },
          ],
        },
        4000,
      ),
    ).toBe(true);
    const reloaded = new Store(reopen()).projectAskThread('g109b', created.thread.id);
    expect(reloaded?.messages[1]?.suggestedRelays).toEqual([
      {
        targetGroupId: 'g109a',
        targetGroupName: 'ApiProj109',
        intent: 'request',
        reason: 'API owns invoices endpoint',
        message: 'Please add timezone param',
      },
    ]);
  });

  it('repairs early cross-project-communication DBs at user_version 107 that already have shared/project_links without sidebar pinning columns', () => {
    const store = new Store(db);
    store.createGroup({ id: 'g_early_a', name: 'ApiEarly' });
    store.createGroup({ id: 'g_early_b', name: 'WebEarly' });
    store.setTaskGroup('g_early_a', true, 'API', 1000);
    store.setTaskGroup('g_early_b', true, 'Web', 2000);
    store.saveProjectLink({
      id: 'plk_early',
      fromGroupId: 'g_early_b',
      toGroupId: 'g_early_a',
      relation: 'depends-on',
      createdAt: 1000,
      updatedAt: 1000,
    });
    // Simulate a pre-merge cross-project-communication DB at user_version = 107:
    // drop schema 109..111's additions and main's 107 pinning/ordering columns and drop the newer unique index while keeping `shared`, `project_links`, `project_relays`.
    db.exec(
      `${UNDO_SCHEMA_109} DROP INDEX IF EXISTS project_links_pair; ALTER TABLE conversations DROP COLUMN sort_order; ALTER TABLE conversations DROP COLUMN pin_position; ALTER TABLE conversation_groups DROP COLUMN task_position; ALTER TABLE conversation_groups DROP COLUMN pin_position; ALTER TABLE conversation_groups DROP COLUMN pinned_at; PRAGMA user_version = 107;`,
    );
    const repaired = reopen();
    expect(Number((repaired.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(116);
    const groupCols = (repaired.prepare("PRAGMA table_info('conversation_groups')").all() as { name: string }[]).map((c) => c.name);
    expect(groupCols).toEqual(expect.arrayContaining(['pinned_at', 'pin_position', 'task_position']));
    const ledgerCols = (repaired.prepare("PRAGMA table_info('project_ledger')").all() as { name: string }[]).map((c) => c.name);
    expect(ledgerCols).toContain('shared');
    const idx = repaired.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'project_links_pair'").get();
    expect(idx).toBeTruthy();
    const after = new Store(repaired);
    expect(after.projectLinks('g_early_b')).toHaveLength(1);
    expect(
      after
        .listGroups()
        .filter((g) => g.task)
        .map((g) => g.id),
    ).toEqual(['g_early_b', 'g_early_a']);
  });

  it('migrates schema 109 to 110 adding project_relays.resumes/lang and persisting them across restarts', () => {
    const store = new Store(db);
    store.createGroup({ id: 'g110a', name: 'ApiProj110' });
    store.createGroup({ id: 'g110b', name: 'WebProj110' });
    store.setTaskGroup('g110a', true, 'API', 1000);
    store.setTaskGroup('g110b', true, 'Web', 2000);
    db.exec(`${UNDO_SCHEMA_110} PRAGMA user_version = 109;`);
    const upgraded = reopen();
    expect(Number((upgraded.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(116);
    const relayCols = (upgraded.prepare("PRAGMA table_info('project_relays')").all() as { name: string }[]).map((c) => c.name);
    expect(relayCols).toEqual(expect.arrayContaining(['resumes', 'lang']));
    const storeAfter = new Store(upgraded);
    storeAfter.saveProjectRelay({
      id: 'rel_110',
      threadId: 'th_110',
      fromGroupId: 'g110b',
      fromGroupName: 'WebProj110',
      toGroupId: 'g110a',
      toGroupName: 'ApiProj110',
      intent: 'question',
      origin: 'user',
      fromPermission: 'read-only',
      hop: 0,
      chain: ['g110b'],
      text: 'Which endpoint version?',
      status: 'answering',
      resumes: 2,
      lang: 'en',
      createdAt: 3000,
      updatedAt: 3000,
    });
    const reloaded = new Store(reopen());
    const relay = reloaded.projectRelay('rel_110');
    expect(relay?.resumes).toBe(2);
    expect(relay?.lang).toBe('en');
  });

  it('migrates schema 110 to 111 adding tech_depth and task_tech_depth and persisting them across restarts', () => {
    db.exec(`${UNDO_SCHEMA_111} PRAGMA user_version = 110;`);
    const upgraded = reopen();
    expect(Number((upgraded.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(116);
    const tables = (
      upgraded
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('action_guard_rules', 'inbound_channels', 'ops_audit_log')",
        )
        .all() as { name: string }[]
    )
      .map((r) => r.name)
      .sort();
    expect(tables).toEqual(['action_guard_rules', 'inbound_channels', 'ops_audit_log']);
    const convCols = (upgraded.prepare("PRAGMA table_info('conversations')").all() as { name: string }[]).map((c) => c.name);
    const groupCols = (upgraded.prepare("PRAGMA table_info('conversation_groups')").all() as { name: string }[]).map((c) => c.name);
    expect(convCols).toContain('tech_depth');
    expect(groupCols).toContain('task_tech_depth');

    const storeAfter = new Store(upgraded);
    storeAfter.createGroup({ id: 'g111', name: 'PlainProj' });
    storeAfter.setTaskGroup('g111', true, 'Keep it plain', Date.now(), { techDepth: 'plain' });
    const conv = { ...sampleConversation(), id: 'c111', settings: { ...sampleConversation().settings, techDepth: 'technical' as const } };
    storeAfter.create(conv);

    const storeReloaded = new Store(reopen());
    expect(storeReloaded.getGroup('g111')?.task?.techDepth).toBe('plain');
    expect(storeReloaded.get('c111')?.settings.techDepth).toBe('technical');
  });

  it('migrates schema 112 to 113 adding experience distillation tables and persisting distilled skills across restarts', () => {
    db.exec(`${UNDO_SCHEMA_113} PRAGMA user_version = 112;`);
    const upgraded = reopen();
    expect(Number((upgraded.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(116);
    const storeAfter = new Store(upgraded);
    const now = Date.now();
    storeAfter.saveDistilledSkill({
      id: 'ds_mig_113',
      slug: 'mig-check',
      name: 'Migration check',
      description: 'Verify schema migration. Do not use for UI styling.',
      whenToUse: 'When adding SQLite schema migrations.',
      doNotUseWhen: 'When editing CSS only.',
      body: '## Steps\n1. Add UNDO_SCHEMA_N.',
      scope: 'global',
      state: 'pending',
      userEdited: false,
      evidenceCount: 2,
      evidenceSources: [{ kind: 'chat', conversationId: 'c1' }],
      telemetry: { attachedCount: 0, usedCount: 0, dismissedCount: 0 },
      currentVersion: 1,
      createdAt: now,
      updatedAt: now,
    });
    const storeReloaded = new Store(reopen());
    expect(storeReloaded.distilledSkill('ds_mig_113')).toMatchObject({
      slug: 'mig-check',
      scope: 'global',
      state: 'pending',
    });
  });

  it('migrates schema 113 to 114 moving legacy workspace_ask_messages into workspace_ask_threads and supporting multiple threads and delete', () => {
    db.exec(`${UNDO_SCHEMA_114} PRAGMA user_version = 113;`);
    db.prepare('INSERT INTO workspace_ask_state (id, lead_provider, lead_name, updated_at) VALUES (1, ?, ?, ?)').run(
      'codex',
      'OpenAI Codex',
      5000,
    );
    db.prepare(
      `INSERT INTO workspace_ask_messages (id, seq, role, text, status, created_at)
       VALUES ('u-old', 1, 'user', 'Legacy question', 'done', 4000),
              ('a-old', 2, 'agent', 'Legacy answer', 'done', 4500)`,
    ).run();

    const upgraded = reopen();
    expect(Number((upgraded.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(116);
    expect(upgraded.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'workspace_ask_state'").get()).toBeUndefined();

    const storeAfter = new Store(upgraded);
    const list = storeAfter.workspaceAskList();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: 'default', question: 'Legacy question', status: 'done', turns: 1, updatedAt: 5000 });
    const legacy = storeAfter.workspaceAskThreadById('default');
    expect(legacy?.leadProvider).toBe('codex');
    expect(legacy?.messages.map((m) => m.text)).toEqual(['Legacy question', 'Legacy answer']);

    // Creating a second independent thread preserves the migrated thread and orders newest first.
    const second = storeAfter.createWorkspaceAskThread({
      question: 'Second workspace question',
      leadProvider: 'claude',
      leadName: 'Claude Code',
      now: 6000,
    });
    storeAfter.finishWorkspaceAskMessage(second.agentMessageId, { status: 'done', text: 'Second answer' }, 6100);
    expect(storeAfter.workspaceAskList().map((th) => th.question)).toEqual(['Second workspace question', 'Legacy question']);

    // Deleting only the migrated thread leaves the second thread intact across reopen.
    const del = storeAfter.deleteWorkspaceAskThread('default');
    expect(del).toMatchObject({ ok: true, remainingCount: 1 });
    const reloaded = new Store(reopen());
    expect(reloaded.workspaceAskList().map((th) => th.question)).toEqual(['Second workspace question']);
    expect(reloaded.workspaceAskThreadById('default')).toBeUndefined();
  });

  it('migrates schema 113 to 114 cleanly when workspace_ask_state has a row but workspace_ask_messages is empty', () => {
    db.exec(`${UNDO_SCHEMA_114} PRAGMA user_version = 113;`);
    db.prepare('INSERT INTO workspace_ask_state (id, lead_provider, lead_name, updated_at) VALUES (1, ?, ?, ?)').run(
      'claude',
      'Claude Code',
      1234,
    );

    const upgraded = reopen();
    expect(Number((upgraded.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(116);
    expect(upgraded.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'workspace_ask_state'").get()).toBeUndefined();
    const storeAfter = new Store(upgraded);
    expect(storeAfter.workspaceAskList()).toEqual([]);
  });

  it('migrates schema 114 to 115 creating proactive_items, proactive_feedback, and proactive_calibration tables', () => {
    db.exec(`${UNDO_SCHEMA_115} PRAGMA user_version = 114;`);
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'proactive_items'").get()).toBeUndefined();
    const upgraded = reopen();
    expect(Number((upgraded.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(116);
    for (const table of ['proactive_items', 'proactive_feedback', 'proactive_calibration']) {
      expect(upgraded.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '${table}'`).get(), table).toBeDefined();
    }
  });

  it('repairs early labs-proactive DBs at schema 112 that already have proactive_items without action_guard_rules', () => {
    // Simulate a pre-merge labs-proactive DB at user_version = 112:
    // drop migrations 112..114 and 116 tables while keeping proactive_items/proactive_feedback/proactive_calibration.
    db.exec(`
      ${UNDO_SCHEMA_116}
      DROP INDEX IF EXISTS workspace_ask_messages_by_thread; DROP TABLE IF EXISTS workspace_ask_messages;
      DROP INDEX IF EXISTS workspace_ask_threads_by_updated; DROP TABLE IF EXISTS workspace_ask_threads;
      CREATE TABLE IF NOT EXISTS workspace_ask_state (id INTEGER PRIMARY KEY CHECK (id = 1), lead_provider TEXT NOT NULL, lead_name TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS workspace_ask_messages (id TEXT PRIMARY KEY, seq INTEGER NOT NULL, role TEXT NOT NULL CHECK (role IN ('user', 'agent')), text TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('streaming', 'done', 'error', 'aborted')), error TEXT, routes_json TEXT, created_at INTEGER NOT NULL, duration_ms INTEGER, cost_usd REAL, input_tokens INTEGER, output_tokens INTEGER, attachments_json TEXT, resumes INTEGER NOT NULL DEFAULT 0, lang TEXT, notices_json TEXT);
      CREATE INDEX IF NOT EXISTS workspace_ask_messages_by_seq ON workspace_ask_messages(seq);
      DROP INDEX IF EXISTS experience_digests_updated; DROP TABLE IF EXISTS experience_digests;
      DROP INDEX IF EXISTS experience_dream_runs_started; DROP TABLE IF EXISTS experience_dream_runs;
      DROP INDEX IF EXISTS experience_patterns_state; DROP TABLE IF EXISTS experience_patterns;
      DROP INDEX IF EXISTS experience_skill_versions_skill; DROP TABLE IF EXISTS experience_skill_versions;
      DROP INDEX IF EXISTS experience_skills_scope; DROP INDEX IF EXISTS experience_skills_state; DROP TABLE IF EXISTS experience_skills;
      DROP INDEX IF EXISTS ops_audit_log_created; DROP TABLE IF EXISTS ops_audit_log;
      DROP INDEX IF EXISTS inbound_channels_enabled; DROP TABLE IF EXISTS inbound_channels;
      DROP INDEX IF EXISTS action_guard_rules_enabled; DROP TABLE IF EXISTS action_guard_rules;
      PRAGMA user_version = 112;
    `);
    const repaired = reopen();
    expect(Number((repaired.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(116);
    for (const table of [
      'action_guard_rules',
      'inbound_channels',
      'ops_audit_log',
      'experience_skills',
      'workspace_ask_threads',
      'proactive_items',
      'external_bot_clients',
    ]) {
      expect(repaired.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '${table}'`).get(), table).toBeDefined();
    }
  });

  it('migrates schema 115 to schema 116 adding conversations.bot_source and external_bot_* tables cleanly', () => {
    db.exec(`${UNDO_SCHEMA_116} PRAGMA user_version = 115;`);
    const upgraded = reopen();
    expect(Number((upgraded.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(116);
    const convCols = (upgraded.prepare("PRAGMA table_info('conversations')").all() as { name: string }[]).map((c) => c.name);
    expect(convCols).toContain('bot_source');
    const groupCols = (upgraded.prepare("PRAGMA table_info('conversation_groups')").all() as { name: string }[]).map((c) => c.name);
    expect(groupCols).toContain('bot_source');
    const tables = (upgraded.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
    expect(tables).toEqual(
      expect.arrayContaining(['external_bot_clients', 'external_bot_tokens', 'external_bot_oauth_codes', 'external_bot_oauth_pending']),
    );
  });

  it('repairs pre-merge feat/external-bot-mcp databases at schema 104, 105, 111, 112, and 115 without duplicate column errors', () => {
    const undo115KeepingBots = `
      DROP INDEX IF EXISTS idx_proactive_feedback_created; DROP INDEX IF EXISTS idx_proactive_items_state_created;
      DROP TABLE IF EXISTS proactive_calibration; DROP TABLE IF EXISTS proactive_feedback; DROP TABLE IF EXISTS proactive_items;
    `;
    const undo112To115KeepingBots = `
      ${undo115KeepingBots}
      DROP INDEX IF EXISTS workspace_ask_messages_by_thread; DROP TABLE IF EXISTS workspace_ask_messages;
      DROP INDEX IF EXISTS workspace_ask_threads_by_updated; DROP TABLE IF EXISTS workspace_ask_threads;
      CREATE TABLE IF NOT EXISTS workspace_ask_state (id INTEGER PRIMARY KEY CHECK (id = 1), lead_provider TEXT NOT NULL, lead_name TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS workspace_ask_messages (id TEXT PRIMARY KEY, seq INTEGER NOT NULL, role TEXT NOT NULL CHECK (role IN ('user', 'agent')), text TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('streaming', 'done', 'error', 'aborted')), error TEXT, routes_json TEXT, created_at INTEGER NOT NULL, duration_ms INTEGER, cost_usd REAL, input_tokens INTEGER, output_tokens INTEGER, attachments_json TEXT, resumes INTEGER NOT NULL DEFAULT 0, lang TEXT, notices_json TEXT);
      CREATE INDEX IF NOT EXISTS workspace_ask_messages_by_seq ON workspace_ask_messages(seq);
      DROP INDEX IF EXISTS experience_digests_updated; DROP TABLE IF EXISTS experience_digests;
      DROP INDEX IF EXISTS experience_dream_runs_started; DROP TABLE IF EXISTS experience_dream_runs;
      DROP INDEX IF EXISTS experience_patterns_state; DROP TABLE IF EXISTS experience_patterns;
      DROP INDEX IF EXISTS experience_skill_versions_skill; DROP TABLE IF EXISTS experience_skill_versions;
      DROP INDEX IF EXISTS experience_skills_scope; DROP INDEX IF EXISTS experience_skills_state; DROP TABLE IF EXISTS experience_skills;
      DROP INDEX IF EXISTS ops_audit_log_created; DROP TABLE IF EXISTS ops_audit_log;
      DROP INDEX IF EXISTS inbound_channels_enabled; DROP TABLE IF EXISTS inbound_channels;
      DROP INDEX IF EXISTS action_guard_rules_enabled; DROP TABLE IF EXISTS action_guard_rules;
    `;
    const undo105To115KeepingBots = `
      ${undo112To115KeepingBots}
      ALTER TABLE conversation_groups DROP COLUMN task_tech_depth;
      ALTER TABLE conversations DROP COLUMN tech_depth;
      ALTER TABLE project_ask_messages DROP COLUMN suggested_relays_json;
      DROP INDEX IF EXISTS project_relays_thread; DROP INDEX IF EXISTS project_relays_to; DROP INDEX IF EXISTS project_relays_from; DROP TABLE IF EXISTS project_relays;
      DROP INDEX IF EXISTS project_links_pair; DROP INDEX IF EXISTS project_links_to; DROP INDEX IF EXISTS project_links_from; DROP TABLE IF EXISTS project_links;
      ALTER TABLE project_ledger DROP COLUMN shared;
      ALTER TABLE conversations DROP COLUMN sort_order; ALTER TABLE conversations DROP COLUMN pin_position;
      ALTER TABLE conversation_groups DROP COLUMN task_position; ALTER TABLE conversation_groups DROP COLUMN pin_position; ALTER TABLE conversation_groups DROP COLUMN pinned_at;
      ALTER TABLE shares DROP COLUMN tasks; ALTER TABLE shares DROP COLUMN group_id; ALTER TABLE shares DROP COLUMN kind;
      DROP TRIGGER IF EXISTS task_updated_group; ALTER TABLE conversation_groups DROP COLUMN task_extra_roots;
    `;
    // 1. Pre-merge DB at schema 104 (External Bots applied before main's 104..115).
    db.exec(`
      ${undo105To115KeepingBots}
      ALTER TABLE side_follow_up_messages DROP COLUMN notices_json;
      ALTER TABLE side_follow_up_messages DROP COLUMN lang;
      ALTER TABLE side_follow_up_messages DROP COLUMN resumes;
      ALTER TABLE project_ask_messages DROP COLUMN notices_json;
      ALTER TABLE project_ask_messages DROP COLUMN lang;
      ALTER TABLE project_ask_messages DROP COLUMN resumes;
      ALTER TABLE workspace_ask_messages DROP COLUMN notices_json;
      ALTER TABLE workspace_ask_messages DROP COLUMN lang;
      ALTER TABLE workspace_ask_messages DROP COLUMN resumes;
      PRAGMA user_version = 104;
    `);
    const repaired104 = reopen();
    expect(Number((repaired104.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(116);
    for (const table of ['workspace_ask_messages', 'project_ask_messages', 'side_follow_up_messages']) {
      const cols = (repaired104.prepare(`PRAGMA table_info('${table}')`).all() as { name: string }[]).map((c) => c.name);
      expect(cols, table).toEqual(expect.arrayContaining(['resumes', 'lang', 'notices_json']));
    }
    const convCols = (repaired104.prepare("PRAGMA table_info('conversations')").all() as { name: string }[]).map((c) => c.name);
    expect(convCols).toEqual(expect.arrayContaining(['bot_source', 'tech_depth']));
    const groupCols104 = (repaired104.prepare("PRAGMA table_info('conversation_groups')").all() as { name: string }[]).map((c) => c.name);
    expect(groupCols104).toEqual(expect.arrayContaining(['task_extra_roots', 'task_tech_depth']));

    // 2. Pre-merge DB at schema 105 (main's 104 + External Bots applied before main's 105..115).
    repaired104.exec(`${undo105To115KeepingBots} PRAGMA user_version = 105;`);
    const repaired105 = reopen();
    expect(Number((repaired105.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(116);
    const groupCols105 = (repaired105.prepare("PRAGMA table_info('conversation_groups')").all() as { name: string }[]).map((c) => c.name);
    expect(groupCols105).toEqual(expect.arrayContaining(['task_extra_roots', 'pinned_at', 'task_tech_depth', 'bot_source']));
    const relayCols105 = (repaired105.prepare("PRAGMA table_info('project_relays')").all() as { name: string }[]).map((c) => c.name);
    expect(relayCols105).toEqual(expect.arrayContaining(['resumes', 'lang']));

    // 3. Pre-merge DB at schema 111 (main's 104..110 + External Bots applied before main's 111..115).
    repaired105.exec(
      `${undo112To115KeepingBots} ALTER TABLE conversation_groups DROP COLUMN task_tech_depth; ALTER TABLE conversations DROP COLUMN tech_depth; PRAGMA user_version = 111;`,
    );
    const repaired111 = reopen();
    expect(Number((repaired111.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(116);
    const convCols111 = (repaired111.prepare("PRAGMA table_info('conversations')").all() as { name: string }[]).map((c) => c.name);
    expect(convCols111).toEqual(expect.arrayContaining(['bot_source', 'tech_depth']));
    const groupCols111 = (repaired111.prepare("PRAGMA table_info('conversation_groups')").all() as { name: string }[]).map((c) => c.name);
    expect(groupCols111).toEqual(expect.arrayContaining(['task_tech_depth', 'bot_source']));

    // 4. Pre-merge DB at schema 112 (main's 104..111 + External Bots applied before main's 112..115).
    repaired111.exec(`${undo112To115KeepingBots} PRAGMA user_version = 112;`);
    const repaired112 = reopen();
    expect(Number((repaired112.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(116);
    const tables112 = (repaired112.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(
      (t) => t.name,
    );
    expect(tables112).toEqual(
      expect.arrayContaining([
        'action_guard_rules',
        'experience_skills',
        'workspace_ask_threads',
        'proactive_items',
        'external_bot_clients',
      ]),
    );

    // 5. Pre-merge DB at schema 115 (main's 104..114 + External Bots applied before main's 115 proactive tables).
    repaired112.exec(`${undo115KeepingBots} PRAGMA user_version = 115;`);
    const repaired115 = reopen();
    expect(Number((repaired115.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(116);
    const tables115 = (repaired115.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(
      (t) => t.name,
    );
    expect(tables115).toEqual(
      expect.arrayContaining(['proactive_items', 'proactive_feedback', 'proactive_calibration', 'external_bot_clients']),
    );
  });

  it('round-trips memory-recalled message parts and sanitizes malformed persisted entries', () => {
    const store = new Store(db);
    const conv = { ...sampleConversation(), id: 'c_mem_rec' };
    store.create(conv);
    const validMsg: ChatMessage = {
      id: 'm_rec_1',
      author: { kind: 'agent', agentId: 'a1' },
      agentName: 'Claude',
      provider: 'claude',
      createdAt: 100,
      status: 'done',
      parts: [
        {
          type: 'memory-recalled',
          notes: [
            { id: 'm_1', text: 'Always test first.', source: 'pinned', scope: 'global', basis: 'user', kind: 'preference' },
            { id: 'm_2', text: 'Use pnpm here.', source: 'recalled', scope: 'project', cwd: '/repo/app', basis: 'checked', kind: 'fact' },
          ],
        },
        { type: 'text', text: 'Done.' },
      ],
    };
    conv.messages.push(validMsg);
    store.saveMessage(conv.id, validMsg, true);

    const reloaded = new Store(reopen()).get(conv.id)!;
    expect(reloaded.messages[0]!.parts[0]).toEqual(validMsg.parts[0]);

    // Corrupt r.data directly with null, missing fields, and unknown enum values — must sanitize cleanly without throwing.
    db.prepare("UPDATE message_parts SET data = ? WHERE message_id = ? AND type = 'memory-recalled'").run(
      JSON.stringify({
        notes: [
          null,
          'bad',
          { id: '', text: 'empty id', source: 'pinned', scope: 'global' },
          { id: 'm_bad_src', text: 'bad source', source: 'unknown', scope: 'global' },
          { id: 'm_bad_scope', text: 'bad scope', source: 'pinned', scope: 'mars' },
          { id: 'm_ok', text: 'Valid with bad enums', source: 'recalled', scope: 'group', groupId: 'g1', basis: 'bogus', kind: 'bogus' },
        ],
      }),
      validMsg.id,
    );
    const sanitized = new Store(reopen()).get(conv.id)!.messages[0]!.parts[0];
    expect(sanitized).toEqual({
      type: 'memory-recalled',
      notes: [{ id: 'm_ok', text: 'Valid with bad enums', source: 'recalled', scope: 'group', groupId: 'g1' }],
    });
  });

  it('heals unreleased schema-104 databases missing conversation_groups.bot_source on reopen', () => {
    // Simulate a database migrated to user_version = 104 before bot-owned projects added conversation_groups.bot_source.
    db.exec('ALTER TABLE conversation_groups DROP COLUMN bot_source');
    const healed = reopen();
    const cols = healed.prepare("PRAGMA table_info('conversation_groups')").all() as { name: string }[];
    expect(cols.some((c) => c.name === 'bot_source')).toBe(true);
    expect(() => new Store(healed).listGroups()).not.toThrow();
  });
});
