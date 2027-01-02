import { chmodSync, closeSync, lstatSync, mkdirSync, openSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import { dirname, join } from 'node:path';
import type { DatabaseSync as DatabaseSyncType, StatementSync as StatementSyncType } from 'node:sqlite';

export type Database = DatabaseSyncType;
export type Statement = StatementSyncType;

/**
 * Per-connection cache of compiled SQLite statements for static SQL strings.
 * WeakMap-keyed on the Database handle so closed/GC'd databases (e.g. in tests) release all cached statements.
 */
const statementCaches = new WeakMap<Database, Map<string, Statement>>();

export function prepareCached(db: Database, sql: string): Statement {
  let cache = statementCaches.get(db);
  if (!cache) {
    cache = new Map();
    statementCaches.set(db, cache);
  }
  let stmt = cache.get(sql);
  if (!stmt) {
    stmt = db.prepare(sql);
    cache.set(sql, stmt);
  }
  return stmt;
}

// node:sqlite is stable enough for us but may still print an ExperimentalWarning on load.
// Load it with that one warning filtered instead of passing a global --no-warnings flag.
const { DatabaseSync } = (() => {
  const emit = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    if (String(warning).includes('SQLite is an experimental feature')) return;
    return (emit as (...a: unknown[]) => void).call(process, warning, ...rest);
  }) as typeof process.emitWarning;
  try {
    return createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
  } finally {
    process.emitWarning = emit;
  }
})();

/** Builds the fixed project activity triggers. A project's last activity survives a deletion
 * and never goes backwards, even when the clock moves between writes. */
function touchProject(group: string, time = "CAST(ROUND(unixepoch('subsec') * 1000) AS INTEGER)"): string {
  return `UPDATE conversation_groups SET task_updated_at = MAX(task_updated_at, ${time})
          WHERE id = ${group} AND task_since IS NOT NULL;`;
}

/** Schema 88 DDL for user-connected custom ACP harnesses (shared with `repairMissingCustomAcpTable`). */
const CUSTOM_ACP_HARNESSES_DDL = `CREATE TABLE IF NOT EXISTS custom_acp_harnesses (
    id                    TEXT PRIMARY KEY,
    name                  TEXT NOT NULL,
    bin                   TEXT NOT NULL,
    args_json             TEXT NOT NULL DEFAULT '[]',
    auth_mode             TEXT NOT NULL DEFAULT 'own',
    default_model         TEXT NOT NULL DEFAULT '',
    default_effort        TEXT NOT NULL DEFAULT '',
    probe_json            TEXT NOT NULL,
    warnings_acknowledged INTEGER NOT NULL DEFAULT 0,
    created_at            INTEGER NOT NULL,
    updated_at            INTEGER NOT NULL
  );`;

/** Each entry upgrades the schema by one version (tracked in PRAGMA user_version). */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE app_settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE provider_settings (
    provider       TEXT PRIMARY KEY,
    bin            TEXT NOT NULL DEFAULT '',
    api_key        TEXT NOT NULL DEFAULT '',
    default_model  TEXT NOT NULL DEFAULT '',
    default_effort TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE conversations (
    id         TEXT PRIMARY KEY,
    title      TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    mode       TEXT NOT NULL,
    rounds     INTEGER NOT NULL,
    max_hops   INTEGER NOT NULL,
    permission TEXT NOT NULL,
    cwd        TEXT NOT NULL
  );

  CREATE TABLE conversation_agents (
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    agent_id        TEXT NOT NULL,
    position        INTEGER NOT NULL,
    name            TEXT NOT NULL,
    provider        TEXT NOT NULL,
    role            TEXT NOT NULL,
    model           TEXT,
    effort          TEXT,
    PRIMARY KEY (conversation_id, agent_id)
  );

  -- Per-agent CLI session (survives team edits, so not tied to conversation_agents).
  CREATE TABLE agent_sessions (
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    agent_id        TEXT NOT NULL,
    provider        TEXT,
    session_id      TEXT,
    PRIMARY KEY (conversation_id, agent_id)
  );

  -- Which chat messages each agent has already been shown.
  CREATE TABLE agent_seen (
    conversation_id TEXT NOT NULL,
    agent_id        TEXT NOT NULL,
    message_id      TEXT NOT NULL,
    PRIMARY KEY (conversation_id, agent_id, message_id),
    FOREIGN KEY (conversation_id, agent_id)
      REFERENCES agent_sessions(conversation_id, agent_id) ON DELETE CASCADE
  );

  CREATE TABLE messages (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    seq             INTEGER NOT NULL,
    author_kind     TEXT NOT NULL,
    agent_id        TEXT,
    agent_name      TEXT,
    provider        TEXT,
    created_at      INTEGER NOT NULL,
    status          TEXT NOT NULL,
    passed          INTEGER NOT NULL DEFAULT 0,
    error           TEXT,
    round           INTEGER,
    duration_ms     INTEGER,
    cost_usd        REAL,
    input_tokens    INTEGER,
    output_tokens   INTEGER
  );
  CREATE INDEX messages_by_conversation ON messages(conversation_id, seq);

  CREATE TABLE message_parts (
    message_id  TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    idx         INTEGER NOT NULL,
    type        TEXT NOT NULL,
    text        TEXT,
    tool_id     TEXT,
    tool_name   TEXT,
    tool_detail TEXT,
    tool_status TEXT,
    PRIMARY KEY (message_id, idx)
  );

  CREATE TABLE presets (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    description TEXT,
    mode        TEXT NOT NULL,
    rounds      INTEGER NOT NULL,
    max_hops    INTEGER NOT NULL,
    permission  TEXT NOT NULL,
    created_at  INTEGER NOT NULL
  );

  CREATE TABLE preset_agents (
    preset_id TEXT NOT NULL REFERENCES presets(id) ON DELETE CASCADE,
    position  INTEGER NOT NULL,
    agent_id  TEXT NOT NULL,
    name      TEXT NOT NULL,
    provider  TEXT NOT NULL,
    role      TEXT NOT NULL,
    model     TEXT,
    effort    TEXT,
    PRIMARY KEY (preset_id, position)
  );
  `,
  // 2: change tracking per turn and per-agent git worktrees for parallel mode.
  `
  ALTER TABLE messages ADD COLUMN change_root TEXT;
  ALTER TABLE messages ADD COLUMN change_base TEXT;
  ALTER TABLE messages ADD COLUMN change_head TEXT;
  ALTER TABLE messages ADD COLUMN change_isolated INTEGER;
  ALTER TABLE messages ADD COLUMN change_branch TEXT;

  CREATE TABLE message_changes (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    idx        INTEGER NOT NULL,
    path       TEXT NOT NULL,
    status     TEXT NOT NULL,
    added      INTEGER,
    deleted    INTEGER,
    PRIMARY KEY (message_id, idx)
  );

  CREATE TABLE agent_worktrees (
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    agent_id        TEXT NOT NULL,
    repo_root       TEXT NOT NULL,
    path            TEXT NOT NULL,
    branch          TEXT NOT NULL,
    base_commit     TEXT NOT NULL,
    needs_reset     INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (conversation_id, agent_id)
  );
  `,
  // 3: why a tool call failed or was refused.
  `
  ALTER TABLE message_parts ADD COLUMN tool_error TEXT;
  `,
  // 4: auto-team conversations (the lead agent designs the team) and its team design messages.
  `
  ALTER TABLE conversations ADD COLUMN auto_team INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE messages ADD COLUMN plan TEXT;
  `,
  // 5: approvals asked in the chat, agents' thinking / plans, and tool output.
  `
  ALTER TABLE conversations ADD COLUMN approvals TEXT;
  ALTER TABLE conversations ADD COLUMN allow_rules TEXT;
  ALTER TABLE message_parts ADD COLUMN tool_output TEXT;
  ALTER TABLE message_parts ADD COLUMN data TEXT;
  `,
  // 6: messages sent while the team replies wait in a queue, and are marked once delivered.
  `
  ALTER TABLE conversations ADD COLUMN queue TEXT;
  ALTER TABLE messages ADD COLUMN queued INTEGER;
  `,
  // 7: an agent asked the user something: where the team stopped, and the question.
  `
  ALTER TABLE conversations ADD COLUMN pause TEXT;
  ALTER TABLE messages ADD COLUMN asked INTEGER;
  `,
  // 8: sidebar groups. A conversation in no group is in the default group, "Other"; deleting a group
  // moves its conversations there. group_source: who put it in its group ('user', or 'auto' when the
  // lead agent sorted it by its first message); a conversation is sorted automatically only once.
  `
  CREATE TABLE conversation_groups (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    position   INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  ALTER TABLE conversations ADD COLUMN group_id TEXT REFERENCES conversation_groups(id) ON DELETE SET NULL;
  ALTER TABLE conversations ADD COLUMN group_source TEXT;
  `,
  // 9: each agent's exceptions to the tool library's defaults (JSON: tool key -> on / off).
  `
  ALTER TABLE conversation_agents ADD COLUMN tools TEXT;
  ALTER TABLE preset_agents ADD COLUMN tools TEXT;
  `,
  // 10: what each CLI loads by itself that Harness Relay's runs leave out (comma-separated parts:
  // skills, mcp, instructions, memory).
  `
  ALTER TABLE provider_settings ADD COLUMN native_off TEXT NOT NULL DEFAULT '';
  `,
  // 11: single items of what each CLI loads by itself that Harness Relay's runs leave out (JSON:
  // kind -> ids, see NativeItemsOff).
  `
  ALTER TABLE provider_settings ADD COLUMN native_items TEXT NOT NULL DEFAULT '{}';
  `,
  // 12: schedules — a message a conversation's team is sent at set times (one per conversation;
  // repeat: JSON ScheduleRepeat) — and the user messages they sent.
  `
  CREATE TABLE schedules (
    conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
    text        TEXT NOT NULL,
    repeat      TEXT NOT NULL,
    time_zone   TEXT NOT NULL,
    lang        TEXT NOT NULL,
    enabled     INTEGER NOT NULL,
    approvals   TEXT NOT NULL,
    missed      TEXT NOT NULL,
    updated_at  INTEGER NOT NULL,
    next_run_at INTEGER,
    last_run_at INTEGER,
    last_result TEXT,
    last_error  TEXT
  );
  CREATE INDEX schedules_due ON schedules(enabled, next_run_at);
  ALTER TABLE messages ADD COLUMN scheduled INTEGER;
  `,
  // 13: auto team for every question. auto_team no longer means "the team is still to be designed"
  // but "the lead agent designs the team for each new question", so every conversation gets it;
  // auto_confirm: the lead agent's team answers without waiting for the user to confirm it.
  `
  ALTER TABLE conversations ADD COLUMN auto_confirm INTEGER NOT NULL DEFAULT 0;
  UPDATE conversations SET auto_team = 1;
  `,
  // 14: a schedule may open a new conversation each time (new_chat), and remembers the last one it
  // opened (last_chat_id).
  `
  ALTER TABLE schedules ADD COLUMN new_chat INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE schedules ADD COLUMN last_chat_id TEXT;
  `,
  // 15: conversations shared as secret gists (id: the gist's), listed in Settings to remove. A share
  // outlives its conversation (the gist is still on GitHub), so it has no foreign key.
  `
  CREATE TABLE shares (
    id               TEXT PRIMARY KEY,
    conversation_id  TEXT NOT NULL,
    title            TEXT NOT NULL,
    up_to_message_id TEXT,
    up_to_agent      TEXT,
    url              TEXT NOT NULL,
    gist_url         TEXT NOT NULL,
    created_at       INTEGER NOT NULL
  );
  `,
  // 16: a share may take along files its replies link to (files: how many), in a second secret gist
  // (files_gist: its id); a files gist left without its page, when neither the page nor deleting the
  // files went through (unfinished), is listed to be removed.
  `
  ALTER TABLE shares ADD COLUMN files INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE shares ADD COLUMN files_gist TEXT;
  ALTER TABLE shares ADD COLUMN unfinished INTEGER NOT NULL DEFAULT 0;
  `,
  `
  ALTER TABLE conversations ADD COLUMN branch TEXT;
  `,
  // 18: signed-in browsers and one-time sign-in codes (src/server/auth.ts). Only hashes: of each
  // session's cookie secret and header key, and of each code.
  `
  CREATE TABLE auth_sessions (
    id           TEXT PRIMARY KEY,
    cookie_hash  TEXT NOT NULL,
    key_hash     TEXT NOT NULL,
    label        TEXT,
    created_at   INTEGER NOT NULL,
    last_used_at INTEGER NOT NULL
  );
  CREATE TABLE auth_codes (
    hash       TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL
  );
  `,
  // 19: more than one account per CLI. provider_accounts: the accounts besides each CLI's default one
  // (each with a folder of its own for the CLI, and maybe an API key of its own; the key moves to the
  // system keyring like the default account's); account_label: the default account's name. Agents,
  // templates and agent sessions name their account (NULL = the default account); the lead agent's is
  // in its JSON setting.
  `
  CREATE TABLE provider_accounts (
    id         TEXT PRIMARY KEY,
    provider   TEXT NOT NULL,
    label      TEXT NOT NULL,
    api_key    TEXT NOT NULL DEFAULT '',
    position   INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  ALTER TABLE provider_settings ADD COLUMN account_label TEXT NOT NULL DEFAULT '';
  ALTER TABLE conversation_agents ADD COLUMN account TEXT;
  ALTER TABLE preset_agents ADD COLUMN account TEXT;
  ALTER TABLE agent_sessions ADD COLUMN account TEXT;
  `,
  // 20: each account has its own default model and effort, and its own choice of what Harness Relay's
  // runs leave out of what the CLI loads by itself (its home has its own skills, MCP servers, hooks and
  // memory). The default account's stay in provider_settings; the accounts there were get the CLI's
  // values, so they run as before.
  `
  ALTER TABLE provider_accounts ADD COLUMN default_model TEXT NOT NULL DEFAULT '';
  ALTER TABLE provider_accounts ADD COLUMN default_effort TEXT NOT NULL DEFAULT '';
  ALTER TABLE provider_accounts ADD COLUMN native_off TEXT NOT NULL DEFAULT '';
  ALTER TABLE provider_accounts ADD COLUMN native_items TEXT NOT NULL DEFAULT '{}';
  UPDATE provider_accounts SET
    default_model = COALESCE((SELECT s.default_model FROM provider_settings s WHERE s.provider = provider_accounts.provider), ''),
    default_effort = COALESCE((SELECT s.default_effort FROM provider_settings s WHERE s.provider = provider_accounts.provider), ''),
    native_off = COALESCE((SELECT s.native_off FROM provider_settings s WHERE s.provider = provider_accounts.provider), ''),
    native_items = COALESCE((SELECT s.native_items FROM provider_settings s WHERE s.provider = provider_accounts.provider), '{}');
  `,
  // 21: more than one working directory per conversation, each tracked as the first is. extra_cwds:
  // the ones after cwd (a JSON array; NULL: none). more_changes: a turn's changes in the repositories
  // after the first one it changed (a JSON array of MessageChanges, files included; the first stays in
  // the change_* columns and message_changes). agent_worktrees: a worktree per agent for each
  // repository, so repo_root joins the key.
  `
  ALTER TABLE conversations ADD COLUMN extra_cwds TEXT;
  ALTER TABLE messages ADD COLUMN more_changes TEXT;
  CREATE TABLE agent_worktrees_by_root (
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    agent_id        TEXT NOT NULL,
    repo_root       TEXT NOT NULL,
    path            TEXT NOT NULL,
    branch          TEXT NOT NULL,
    base_commit     TEXT NOT NULL,
    needs_reset     INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (conversation_id, agent_id, repo_root)
  );
  INSERT INTO agent_worktrees_by_root (conversation_id, agent_id, repo_root, path, branch, base_commit, needs_reset)
    SELECT conversation_id, agent_id, repo_root, path, branch, base_commit, needs_reset FROM agent_worktrees;
  DROP TABLE agent_worktrees;
  ALTER TABLE agent_worktrees_by_root RENAME TO agent_worktrees;
  `,
  // 22: model backends for the open agents (src/server/backends.ts): the user's OpenAI-compatible
  // endpoints (id: the slug their models' ids start with), and an API backend's key (id: openai,
  // anthropic or xai) only while there is no credential store to keep it in. Endpoints' keys likewise.
  `
  CREATE TABLE model_backends (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL DEFAULT '',
    base_url   TEXT NOT NULL DEFAULT '',
    models     TEXT NOT NULL DEFAULT '[]',
    api_key    TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  `,
  // 23: the permission of each member's latest run (agent_sessions.permission): a turn with a higher
  // one does not resume the session. Kept here, never in a file an agent can write. NULL: not recorded
  // (sessions from before), taken as read-only.
  `
  ALTER TABLE agent_sessions ADD COLUMN permission TEXT;
  `,
  // 24: the same per CLI the member ran on (agent_sessions.by_cli, JSON: provider → { permission,
  // mustEmpty }), since each open agent keeps a state folder of its own for the member: one written at
  // a lower permission is emptied before that CLI runs with a higher one, and the flag that says it
  // must be stays until it has been.
  `
  ALTER TABLE agent_sessions ADD COLUMN by_cli TEXT;
  `,
  // 25: whether the user lets a CLI's commands use a terminal in the relay sandbox
  // (provider_settings.sandbox_terminal, 0/1; OpenHands only, see SANDBOX_TERMINAL_SUPPORT).
  `
  ALTER TABLE provider_settings ADD COLUMN sandbox_terminal INTEGER NOT NULL DEFAULT 0;
  `,
  // 26: the endpoints deleted in Settings (deleted_endpoints, until one of the same id is added
  // again), so that a Claude Code, Codex or Grok member still naming a model of one fails its turn
  // instead of sending it to the CLI's own service; and the backend each member's session was made on
  // (agent_sessions.backend: an endpoint's id; NULL: the CLI's own service, or not recorded, taken as
  // the same), so that a session is not resumed on another one.
  `
  CREATE TABLE deleted_endpoints (
    id         TEXT PRIMARY KEY,
    deleted_at INTEGER NOT NULL
  );
  ALTER TABLE agent_sessions ADD COLUMN backend TEXT;
  `,
  // 27: the browsers' push subscriptions (push_subscriptions), for notifications when agents finish or
  // need the user: the push service's address for the browser (endpoint) and the keys to encrypt for
  // it, the signed-in browser it belongs to (removed with it when it signs out; NULL without sign-in),
  // which alerts it wants (prefs, JSON: done, needs, sound) and the language to write them in.
  `
  CREATE TABLE push_subscriptions (
    endpoint   TEXT PRIMARY KEY,
    session_id TEXT REFERENCES auth_sessions(id) ON DELETE CASCADE,
    p256dh     TEXT NOT NULL,
    auth       TEXT NOT NULL,
    prefs      TEXT NOT NULL,
    lang       TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  `,
  // 28: the secrets kept in the database when there is no OS credential store (secrets: by the name
  // a credential store would file it under, AES-256-GCM encrypted with the key in secrets.key,
  // src/server/secrets.ts), instead of as they are in provider_settings.api_key,
  // provider_accounts.api_key, model_backends.api_key and the tool library's JSON.
  `
  CREATE TABLE secrets (
    name  TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  // 29: lead review: whether the lead agent reviews the team's replies once it has answered
  // (conversations.lead_review, 0/1), and the review a system message carries (messages.review, JSON:
  // LeadReview).
  `
  ALTER TABLE conversations ADD COLUMN lead_review INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE messages ADD COLUMN review TEXT;
  `,
  // 30: pinned conversations (conversations.pinned_at: when the user pinned it; NULL: not pinned),
  // listed above the groups in the sidebar, the one pinned last first.
  `
  ALTER TABLE conversations ADD COLUMN pinned_at INTEGER;
  `,
  // 31: the notification inbox (notifications), what the sidebar's bell lists: each alert the team
  // gave (kind: done, error, approval, confirm, answer, blocked; src/shared/notify.ts), the agent it is about and
  // what it said as one short line, when, and when it was read (read_at; NULL: unread). Removed with
  // its conversation; only the newest INBOX_KEPT are kept (src/server/store.ts).
  `
  CREATE TABLE notifications (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    kind            TEXT NOT NULL,
    agent           TEXT,
    text            TEXT,
    created_at      INTEGER NOT NULL,
    read_at         INTEGER
  );
  CREATE INDEX notifications_by_conversation ON notifications(conversation_id);
  `,
  // 32: a schedule that tracks a goal (schedules.goal; schedules.tracking, JSON: ScheduleTracking) and its
  // webhook (schedules.hook, JSON: ScheduleHook; schedules.hook_hash: the SHA-256 of its token, never the
  // token), and the body a webhook call sent with a scheduled message (messages.event).
  `
  ALTER TABLE schedules ADD COLUMN goal TEXT;
  ALTER TABLE schedules ADD COLUMN tracking TEXT;
  ALTER TABLE schedules ADD COLUMN hook TEXT;
  ALTER TABLE schedules ADD COLUMN hook_hash TEXT;
  ALTER TABLE messages ADD COLUMN event TEXT;
  `,
  // 33: the outbox — what agents asked Harness Relay's tools to send to other people, waiting for the
  // user's Send (args: the call's arguments, JSON; preview: OutboxPreview, JSON).
  `
  CREATE TABLE outbox (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    message_id      TEXT NOT NULL,
    agent_id        TEXT NOT NULL,
    agent_name      TEXT NOT NULL,
    tool            TEXT NOT NULL,
    args            TEXT NOT NULL,
    title           TEXT NOT NULL,
    preview         TEXT NOT NULL,
    status          TEXT NOT NULL,
    result          TEXT,
    created_at      INTEGER NOT NULL,
    decided_at      INTEGER
  );
  CREATE INDEX outbox_conversation ON outbox(conversation_id, status);
  `,
  // 34: the run of a schedule that tracks a goal a reply belongs to (`ChatMessage.tracked`, JSON), so a
  // Retry or Continue of it goes on with the goal, also after a restart.
  `
  ALTER TABLE messages ADD COLUMN tracked TEXT;
  `,
  // 35: an automation that starts when something happens (a schedule whose repeat is `event`): what it
  // keeps of its source between checks (schedules.watch, JSON: ScheduleWatch), and where a scheduled
  // message's <event> block came from when it was not the webhook (messages.event_source: a trigger's source).
  `
  ALTER TABLE schedules ADD COLUMN watch TEXT;
  ALTER TABLE messages ADD COLUMN event_source TEXT;
  `,
  // 36: team checks: a conversation's and a template's check list (conversations.checks,
  // presets.checks, JSON: CheckList), the result a system message carries (messages.checks, JSON:
  // ChecksResult), and where the run of a conversation's latest result started from, which only the
  // server reads, to check it again (check_baselines.data, JSON: StoredBaseline in checks.ts).
  `
  ALTER TABLE conversations ADD COLUMN checks TEXT;
  ALTER TABLE presets ADD COLUMN checks TEXT;
  ALTER TABLE messages ADD COLUMN checks TEXT;
  CREATE TABLE check_baselines (
    conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
    message_id      TEXT NOT NULL,
    data            TEXT NOT NULL
  );
  `,
  // 37: receipts for task submissions and retries.
  `
  CREATE TABLE task_requests (
    scope TEXT NOT NULL, request_id TEXT NOT NULL, digest TEXT NOT NULL,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    queued INTEGER,
    PRIMARY KEY(scope, request_id)
  );
  CREATE INDEX task_requests_conversation ON task_requests(conversation_id);
  `,
  // 38: the original files an automation sends on each run, separate from any message's working copies.
  `
  CREATE TABLE schedule_attachments (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES schedules(conversation_id) ON DELETE CASCADE,
    name TEXT NOT NULL, mime_type TEXT NOT NULL, data BLOB NOT NULL
  );
  CREATE INDEX schedule_files_by_conversation ON schedule_attachments(conversation_id);
  `,
  // 39: the agent CLIs' own features (docs/proposals/agent-cli-features.md). What each CLI account's runs
  // turn on that they otherwise leave off (provider_settings.native_on, provider_accounts.native_on:
  // comma-separated NativeOnPart, so '' keeps every existing account's workflows off); each endpoint
  // model's context window and output limit (model_backends.model_limits, JSON: model id → ModelLimits);
  // whether a conversation sends the user's messages into the speaking member's running turn
  // (conversations.steer); which members' turns a user message went into (messages.steered, JSON: agent
  // ids); and a member's own limits (conversation_agents.limits, preset_agents.limits, JSON: AgentLimits).
  `
  ALTER TABLE provider_settings ADD COLUMN native_on TEXT NOT NULL DEFAULT '';
  ALTER TABLE provider_accounts ADD COLUMN native_on TEXT NOT NULL DEFAULT '';
  ALTER TABLE model_backends ADD COLUMN model_limits TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE conversations ADD COLUMN steer INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE messages ADD COLUMN steered TEXT;
  ALTER TABLE conversation_agents ADD COLUMN limits TEXT;
  ALTER TABLE preset_agents ADD COLUMN limits TEXT;
  `,
  // 40: a user message Relay sent by itself to fix the team checks (messages.auto_fix, JSON: which
  // attempt of how many, ChatMessage.autoFix).
  `
  ALTER TABLE messages ADD COLUMN auto_fix TEXT;
  `,
  // 41: long-term memory (memories): the notes agents and the user keep across conversations, one row
  // each (MemoryNote; author JSON). A note outlives the conversation it came from: deleting that
  // conversation clears conversation_id and message_id, nothing else. Its settings and the last
  // tidying are kept under the `memory` key of app_settings (JSON).
  `
  CREATE TABLE memories (
    id              TEXT PRIMARY KEY,
    text            TEXT NOT NULL,
    cwd             TEXT,
    basis           TEXT NOT NULL,
    state           TEXT NOT NULL,
    pinned          TEXT,
    author          TEXT NOT NULL,
    replaces        TEXT,
    conversation_id TEXT,
    message_id      TEXT,
    reason          TEXT,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL,
    used_at         INTEGER
  );
  CREATE INDEX memories_by_conversation ON memories(conversation_id);
  `,
  // 42: a schedule's fixed command, which Harness Relay runs first each time (docs/architecture.md,
  // "Secrets and fixed commands").
  `
  ALTER TABLE schedules ADD COLUMN command TEXT;
  `,
  // 43: a schedule that only runs its fixed command, never the team (docs/architecture.md, "Secrets and
  // fixed commands").
  `
  ALTER TABLE schedules ADD COLUMN command_only INTEGER NOT NULL DEFAULT 0;
  `,
  // 44: folders an automation sends on each run. A folder is a row of its own (mime_type
  // 'inode/directory', no data) and each of its files a row naming it (schedule_attachments.folder: the
  // folder's id; name: the file's path in it, with '/').
  `
  ALTER TABLE schedule_attachments ADD COLUMN folder TEXT;
  CREATE INDEX schedule_files_by_folder ON schedule_attachments(folder) WHERE folder IS NOT NULL;
  `,
  // 45: the question a plan, member turn or lead review belongs to.
  `ALTER TABLE messages ADD COLUMN usage_question_id TEXT;`,
  // 46: suggestions to explore (Labs, src/server/suggestions.ts): topics the lead agent found in the user's
  // chats (sources, JSON: SuggestionSource[]), waiting for the user's answer, explored in a chat of their own
  // (conversation_id: no reference, the chat may be deleted while the suggestion stays as what the user
  // chose), or declined with the user's reason; read_at: seen in the inbox. Their settings and last pass are
  // in app_settings, key `suggestions`.
  `
  CREATE TABLE suggestions (
    id              TEXT PRIMARY KEY,
    topic           TEXT NOT NULL,
    why             TEXT NOT NULL,
    prompt          TEXT NOT NULL,
    sources         TEXT NOT NULL,
    state           TEXT NOT NULL,
    auto            INTEGER NOT NULL DEFAULT 0,
    conversation_id TEXT,
    cwd             TEXT,
    reason          TEXT,
    created_at      INTEGER NOT NULL,
    answered_at     INTEGER,
    read_at         INTEGER
  );
  `,
  // 47: every session a CLI reported for a run of Harness Relay's (cli_sessions; agents/index.ts `sessionLog`),
  // so that reading the user's own sessions outside Harness Relay leaves them out (src/server/outsideHistory.ts),
  // with when the list began (app_settings `cli_sessions_since`): a session older than that, of a CLI that
  // marks nothing itself, cannot be told apart.
  `
  CREATE TABLE cli_sessions (
    provider   TEXT NOT NULL,
    session_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (provider, session_id)
  );
  INSERT INTO app_settings (key, value) VALUES ('cli_sessions_since', CAST(strftime('%s', 'now') AS INTEGER) * 1000)
    ON CONFLICT(key) DO NOTHING;
  `,
  // 48: task groups (docs/architecture.md, "Task groups"): a sidebar group the user made a task group
  // (conversation_groups.task_since; task_goal: what the task is for, kept when it is made a plain group
  // again), each conversation's purpose in its task (task_purpose; task_purpose_by: 'user' or 'agent', an
  // agent's never replacing the user's), the newest task message when it joined the task (task_joined_seq:
  // its agents get those after it) and the newest one its agents took (task_read_seq), the
  // board's cards (task_cards; author, JSON: TaskAuthor; conversation_id: the thread on it, no reference,
  // cleared when the thread leaves the task) and the messages the threads and the user send each other
  // (task_messages, in the order of seq). A group's cards and messages go with it.
  `
  ALTER TABLE conversation_groups ADD COLUMN task_since INTEGER;
  ALTER TABLE conversation_groups ADD COLUMN task_goal TEXT;
  ALTER TABLE conversations ADD COLUMN task_purpose TEXT;
  ALTER TABLE conversations ADD COLUMN task_purpose_by TEXT;
  ALTER TABLE conversations ADD COLUMN task_read_seq INTEGER;
  ALTER TABLE conversations ADD COLUMN task_joined_seq INTEGER;
  CREATE TABLE task_cards (
    id              TEXT PRIMARY KEY,
    group_id        TEXT NOT NULL REFERENCES conversation_groups(id) ON DELETE CASCADE,
    title           TEXT NOT NULL,
    notes           TEXT,
    status          TEXT NOT NULL,
    conversation_id TEXT,
    author          TEXT NOT NULL,
    position        INTEGER NOT NULL,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL
  );
  CREATE INDEX task_cards_group ON task_cards(group_id, position);
  CREATE TABLE task_messages (
    seq                  INTEGER PRIMARY KEY AUTOINCREMENT,
    id                   TEXT NOT NULL UNIQUE,
    group_id             TEXT NOT NULL REFERENCES conversation_groups(id) ON DELETE CASCADE,
    from_conversation_id TEXT,
    from_title           TEXT,
    from_name            TEXT,
    to_conversation_id   TEXT,
    to_title             TEXT,
    text                 TEXT NOT NULL,
    created_at           INTEGER NOT NULL
  );
  CREATE INDEX task_messages_group ON task_messages(group_id, seq);
  `,
  // 49: the lead member's plan for a project's chats (task_plan, JSON: ProjectPlan), kept with the project while
  // it is being made, waits for the user's review or failed; cleared once its chats start or the user sets it
  // aside, and when the project becomes a plain group.
  `ALTER TABLE conversation_groups ADD COLUMN task_plan TEXT;`,
  // 50: a project's folder (task_root, its root: docs/architecture.md, "Project folders"), its chats' working
  // directory, which their teams share their own worktrees of back into.
  `ALTER TABLE conversation_groups ADD COLUMN task_root TEXT;`,
  // 51: who wrote a card's notes (notes_by: user or agent; none with notes, as before it: the user's), so that
  // an agent's notes never replace the user's.
  `ALTER TABLE task_cards ADD COLUMN notes_by TEXT;`,
  // 52: a message Relay sent by itself for the project messages a chat was sent by name (task_wake, JSON:
  // ChatMessage.taskWake).
  `ALTER TABLE messages ADD COLUMN task_wake TEXT;`,
  // 53: whether a project's chat holds changes in its team's worktree it has not shared (task_unshared: 1, 0, or
  // none: not known yet, as for the chats from before it), for the board's Share with the project.
  `ALTER TABLE conversations ADD COLUMN task_unshared INTEGER;`,
  // 54: the originals attached to a project's goal, with one row per file inside a folder.
  `CREATE TABLE project_attachments (
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL REFERENCES conversation_groups(id) ON DELETE CASCADE,
    name TEXT NOT NULL, mime_type TEXT NOT NULL, data BLOB NOT NULL, folder TEXT
  );
  CREATE INDEX project_files_by_group ON project_attachments(group_id);
  CREATE INDEX project_files_by_folder ON project_attachments(folder) WHERE folder IS NOT NULL;`,
  // 55: activity of the current project, including membership changes and deletes that leave no dated row.
  `ALTER TABLE conversation_groups ADD COLUMN task_updated_at INTEGER;
  UPDATE conversation_groups AS g SET task_updated_at = MAX(
    task_since,
    COALESCE(CAST(CASE WHEN json_valid(task_plan) THEN json_extract(task_plan, '$.at') END AS INTEGER), 0),
    COALESCE((SELECT MAX(updated_at) FROM task_cards WHERE group_id = g.id), 0),
    COALESCE((SELECT MAX(created_at) FROM task_messages WHERE group_id = g.id), 0),
    COALESCE((SELECT MAX(updated_at) FROM conversations WHERE group_id = g.id), 0)
  ) WHERE task_since IS NOT NULL;

  CREATE TRIGGER task_updated_group AFTER UPDATE OF name, task_goal, task_root, task_plan ON conversation_groups
  WHEN OLD.task_since IS NOT NULL AND NEW.task_since IS NOT NULL
    AND (OLD.name IS NOT NEW.name OR OLD.task_goal IS NOT NEW.task_goal OR OLD.task_root IS NOT NEW.task_root OR OLD.task_plan IS NOT NEW.task_plan)
  BEGIN ${touchProject('NEW.id')} END;

  CREATE TRIGGER task_updated_card_added AFTER INSERT ON task_cards BEGIN ${touchProject('NEW.group_id', 'NEW.updated_at')} END;
  CREATE TRIGGER task_updated_card_changed AFTER UPDATE ON task_cards
  WHEN OLD.title IS NOT NEW.title OR OLD.notes IS NOT NEW.notes OR OLD.notes_by IS NOT NEW.notes_by OR OLD.status IS NOT NEW.status
    OR OLD.conversation_id IS NOT NEW.conversation_id OR OLD.position IS NOT NEW.position
  BEGIN ${touchProject('NEW.group_id', 'NEW.updated_at')} END;
  CREATE TRIGGER task_updated_card_removed AFTER DELETE ON task_cards BEGIN ${touchProject('OLD.group_id')} END;
  CREATE TRIGGER task_updated_message AFTER INSERT ON task_messages BEGIN ${touchProject('NEW.group_id', 'NEW.created_at')} END;

  CREATE TRIGGER task_updated_membership AFTER UPDATE OF group_id ON conversations WHEN OLD.group_id IS NOT NEW.group_id
  BEGIN ${touchProject('OLD.group_id')} ${touchProject('NEW.group_id')} END;
  CREATE TRIGGER task_updated_thread_removed AFTER DELETE ON conversations WHEN OLD.group_id IS NOT NULL
  BEGIN ${touchProject('OLD.group_id')} END;
  CREATE TRIGGER task_updated_thread AFTER UPDATE ON conversations WHEN NEW.group_id IS NOT NULL AND (
    OLD.title IS NOT NEW.title OR OLD.updated_at IS NOT NEW.updated_at OR OLD.cwd IS NOT NEW.cwd
    OR OLD.task_purpose IS NOT NEW.task_purpose OR OLD.task_purpose_by IS NOT NEW.task_purpose_by
    OR OLD.task_unshared IS NOT NEW.task_unshared OR COALESCE(OLD.task_read_seq, 0) != COALESCE(NEW.task_read_seq, 0))
  BEGIN ${touchProject('NEW.group_id')} END;`,
  // 56: messages addressed to the user stay on the project board until marked handled.
  `ALTER TABLE task_messages ADD COLUMN to_user INTEGER NOT NULL DEFAULT 0
    CHECK (to_user IN (0,1) AND (to_user = 0 OR to_conversation_id IS NULL));
  ALTER TABLE task_messages ADD COLUMN handled_at INTEGER CHECK (handled_at IS NULL OR to_user = 1);
  ALTER TABLE task_messages ADD COLUMN history_order INTEGER;
  UPDATE task_messages SET history_order = seq;
  CREATE UNIQUE INDEX task_messages_history ON task_messages(group_id, history_order);
  CREATE INDEX task_messages_pending ON task_messages(group_id, seq) WHERE to_user = 1 AND handled_at IS NULL;
  CREATE TRIGGER task_updated_message_handled AFTER UPDATE OF handled_at ON task_messages
    WHEN OLD.handled_at IS NOT NEW.handled_at BEGIN ${touchProject('NEW.group_id', 'NEW.handled_at')} END;`,
  // 57: the ongoing project's review and its durable acceptance receipt, apart from its initial plan.
  `CREATE TABLE project_adjustments (
    group_id TEXT PRIMARY KEY REFERENCES conversation_groups(id) ON DELETE CASCADE,
    reviewed_at INTEGER NOT NULL, plan TEXT
  );
  CREATE TRIGGER task_updated_adjustment_insert AFTER INSERT ON project_adjustments
    BEGIN ${touchProject('NEW.group_id')} END;
  CREATE TRIGGER task_updated_adjustment_update AFTER UPDATE ON project_adjustments
    BEGIN ${touchProject('NEW.group_id')} END;`,
  // 58: retain lead-written message provenance across reloads. Where a former opening and its
  // recipient are still recorded, recover the first matching message from that conversation.
  `ALTER TABLE messages ADD COLUMN suggested INTEGER;
  WITH added AS (
    SELECT a.group_id, a.plan, item.value AS item,
      ROW_NUMBER() OVER (PARTITION BY a.group_id ORDER BY item.key) - 1 AS idx
    FROM project_adjustments a, json_each(a.plan,'$.items') item
    WHERE json_valid(a.plan) AND json_extract(item.value,'$.kind') = 'add'
      AND json_extract(item.value,'$.id') IN (SELECT value FROM json_each(a.plan,'$.launch.selected'))
  ), planned(conversation_id, prompt) AS (
    SELECT chat.value, json_extract(g.task_plan, '$.threads[' || chat.key || '].message')
    FROM conversation_groups g, json_each(g.task_plan,'$.launch.ids') chat
    WHERE json_valid(g.task_plan) AND json_extract(g.task_plan,'$.launch.suggested') = 1
    UNION ALL
    SELECT json_extract(plan, '$.launch.ids[' || idx || ']'), json_extract(item,'$.message') FROM added
  ), openings(conversation_id, prompt) AS (
    SELECT conversation_id, prompt FROM suggestions WHERE conversation_id IS NOT NULL
    UNION ALL
    SELECT p.conversation_id, p.prompt FROM planned p JOIN task_requests r
      ON r.scope = 'project-plan' AND r.request_id = p.conversation_id AND r.conversation_id = p.conversation_id
  )
  UPDATE messages SET suggested = 1 WHERE id IN (
    SELECT (SELECT m.id FROM messages m JOIN message_parts p ON p.message_id = m.id
      WHERE m.conversation_id = o.conversation_id AND m.author_kind = 'user'
        AND p.idx = 0 AND p.type = 'text' AND p.text = o.prompt
      ORDER BY m.seq LIMIT 1) FROM openings o
  );`,
  // 59: atomically queue a review on an actual change of goal in a project with existing chats.
  // A completed selection's receipt survives the new review even when the accepting browser retries.
  `ALTER TABLE project_adjustments ADD COLUMN review_goal INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE project_adjustments ADD COLUMN last_acceptance TEXT;
  UPDATE project_adjustments SET last_acceptance = json_object(
    'version', json_extract(plan,'$.version'), 'selected', plan -> '$.launch.selected', 'ids', plan -> '$.launch.ids')
    WHERE json_valid(plan) AND json_extract(plan,'$.launch.complete') = 1;
  CREATE TRIGGER project_goal_review AFTER UPDATE OF task_goal ON conversation_groups
    WHEN OLD.task_since IS NOT NULL AND NEW.task_since IS NOT NULL AND OLD.task_goal IS NOT NEW.task_goal
      AND EXISTS(SELECT 1 FROM conversations WHERE group_id = NEW.id)
    BEGIN
      INSERT INTO project_adjustments(group_id,reviewed_at,review_goal) VALUES(NEW.id,0,1)
      ON CONFLICT(group_id) DO UPDATE SET review_goal = 1;
    END;`,
  // 60: distinguish project openings (2) from explorations (1) independently of group membership.
  // A surviving project delivery receipt also identifies its writer after move or demotion.
  `UPDATE messages SET suggested = 2 WHERE suggested = 1 AND conversation_id IN (
    SELECT conversation_id FROM task_requests WHERE scope = 'project-plan' AND request_id = conversation_id);
  -- A former suggestion may have aged out of the capped suggestions table. The opening is preceded
  -- by Relay's own system note, with the explanation in the user's language, also copied into branches.
  WITH explorations AS (
    SELECT m.conversation_id FROM messages m JOIN message_parts p ON p.message_id = m.id
    WHERE m.seq = 0 AND m.author_kind = 'system' AND p.idx = 0 AND p.type = 'text'
      AND (p.text GLOB 'The lead member saw in your chats that you may want to know more about this, so it suggested exploring it: *'
        OR p.text GLOB '首席成員從你的對話裡看到你可能想進一步了解這件事，所以提議探索：*')
  )
  UPDATE messages SET suggested = 1 WHERE suggested IS NULL AND id IN (
    SELECT (SELECT m.id FROM messages m WHERE m.conversation_id = e.conversation_id AND m.author_kind = 'user'
      ORDER BY m.seq LIMIT 1) FROM explorations e
  );`,
  // 61: the thread and message that created or last updated a card, so clicking the card opens it there.
  `ALTER TABLE task_cards ADD COLUMN source_thread_id TEXT;
  ALTER TABLE task_cards ADD COLUMN source_message_id TEXT;`,
  // 62: structured values a user submitted from an agent's interactive `ui` card (`ChatMessage.uiReply`).
  `ALTER TABLE messages ADD COLUMN ui_reply TEXT;`,
  // 63: local meeting notes per conversation (transcript segments, scratch notes, context and recording state).
  `CREATE TABLE IF NOT EXISTS meetings (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL UNIQUE REFERENCES conversations(id) ON DELETE CASCADE,
    source          TEXT NOT NULL DEFAULT 'local',
    status          TEXT NOT NULL DEFAULT 'prep',
    title           TEXT NOT NULL DEFAULT '',
    started_at      INTEGER,
    ended_at        INTEGER,
    elapsed_ms      INTEGER NOT NULL DEFAULT 0,
    notes           TEXT NOT NULL DEFAULT '',
    context_json    TEXT NOT NULL DEFAULT '{}',
    audio_mode      TEXT,
    capture_screen  INTEGER NOT NULL DEFAULT 0,
    paused_reason   TEXT,
    last_prompt_seq INTEGER NOT NULL DEFAULT -1,
    updated_at      INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS meeting_segments (
    id         TEXT PRIMARY KEY,
    meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
    seq        INTEGER NOT NULL,
    stream     TEXT NOT NULL,
    speaker    TEXT,
    start_ms   INTEGER NOT NULL,
    end_ms     INTEGER NOT NULL,
    text       TEXT NOT NULL,
    starred    INTEGER NOT NULL DEFAULT 0,
    gap        INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS meeting_segments_by_meeting ON meeting_segments(meeting_id, seq);`,
  // 64: which of a project's tasks depend on which (`TaskThread.dependsOn`), set by the user or by the lead
  // member's plan; deleted with either task leaving the project, and with the project.
  `CREATE TABLE IF NOT EXISTS task_dependencies (
    group_id        TEXT NOT NULL REFERENCES conversation_groups(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    depends_on      TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    PRIMARY KEY (conversation_id, depends_on)
  );
  CREATE INDEX IF NOT EXISTS task_dependencies_group ON task_dependencies(group_id);`,
  // 65: System 1 decision model evaluations recorded on a message's stage (`ChatMessage.decisions`).
  `ALTER TABLE messages ADD COLUMN decisions TEXT;`,
  // 66: the skills an automation sends its message with (`ConversationSchedule.skills`, JSON), picked with `/`.
  `ALTER TABLE schedules ADD COLUMN skills TEXT;`,
  // 67: where the team's turns stood while a run was under way (`Conversation.resume`, JSON), so that a run Harness
  // Relay stopping cut off carries on once it starts again; and a reply `aborted` that way, not by the user's Stop
  // (`ChatMessage.interrupted`).
  `ALTER TABLE conversations ADD COLUMN resume TEXT;
  ALTER TABLE messages ADD COLUMN interrupted INTEGER;`,
  // 68: notifications may also target a project (`group_id`, for suggested task adjustments), removed with the
  // project or when it becomes a plain group. Every row names either a conversation or a project, never both.
  `CREATE TABLE notifications_new (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
    group_id        TEXT REFERENCES conversation_groups(id) ON DELETE CASCADE,
    kind            TEXT NOT NULL,
    agent           TEXT,
    text            TEXT,
    created_at      INTEGER NOT NULL,
    read_at         INTEGER,
    CHECK ((conversation_id IS NOT NULL) != (group_id IS NOT NULL))
  );
  INSERT INTO notifications_new (id, conversation_id, kind, agent, text, created_at, read_at)
    SELECT id, conversation_id, kind, agent, text, created_at, read_at FROM notifications
    WHERE conversation_id IS NOT NULL;
  DROP TABLE notifications;
  ALTER TABLE notifications_new RENAME TO notifications;
  CREATE INDEX notifications_by_conversation ON notifications(conversation_id);
  CREATE INDEX notifications_by_group ON notifications(group_id);`,
  // 69: default file permission level for a project's new tasks (`TaskGroupInfo.permission`: 'read-only' | 'edit' | 'auto' | 'full').
  `ALTER TABLE conversation_groups ADD COLUMN task_permission TEXT;`,
  // 70: how a project's tasks go on once one finishes (`TaskGroupInfo.review`: 'manual' | 'auto', NULL: 'auto', a project
  // made before the choice) and how it was set to start (`TaskGroupInfo.start`); a task's message to the other tasks held
  // until the user approves its sender (`task_messages.held`); and the first message of a lead-planned chat that waits
  // for the tasks it depends on (`task_openings`), deleted with the chat or the project, or once it is sent.
  `ALTER TABLE conversation_groups ADD COLUMN task_review TEXT;
  ALTER TABLE conversation_groups ADD COLUMN task_start TEXT;
  ALTER TABLE task_messages ADD COLUMN held INTEGER;
  CREATE INDEX task_messages_held ON task_messages(group_id, from_conversation_id) WHERE held = 1;
  CREATE TABLE task_openings (
    conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
    group_id        TEXT NOT NULL REFERENCES conversation_groups(id) ON DELETE CASCADE,
    message         TEXT NOT NULL,
    suggested       INTEGER NOT NULL DEFAULT 0,
    lang            TEXT,
    created_at      INTEGER NOT NULL
  );
  CREATE INDEX task_openings_group ON task_openings(group_id);`,
  // 71: durable runs (docs/proposals/durable-runs.md): one record for each run (`durable_runs`: its status, phase,
  // checkpoint and restarts), the timers that wake something later (`durable_timers`: a member's turn put off until a
  // usage limit resets, a model passed over, a pause reminder, a signal or a queued job's wake tried again), what
  // starts a run from outside (`durable_signals`, at most once for each key, with the run it was delivered to) and the
  // run log (`run_events`), and what each Muse Code session was made with (`cli_session_grants`: its permission and
  // denied paths, hashed), so that it resumes after a restart under the same. Where a run's turns stood (`conversations.resume`) and a tracking schedule's run in flight
  // (`tracking.inFlight`) move into run records, and are no longer kept there; a conversation that had both keeps the
  // turns (one run at a time), and the schedule's goal goes on at its next time.
  `CREATE TABLE IF NOT EXISTS durable_runs (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    status          TEXT NOT NULL,
    phase           TEXT NOT NULL,
    origin          TEXT NOT NULL,
    checkpoint      TEXT NOT NULL,
    resumes         INTEGER NOT NULL DEFAULT 0,
    clean           INTEGER NOT NULL DEFAULT 0,
    started_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL,
    ended_at        INTEGER
  );
  CREATE INDEX IF NOT EXISTS durable_runs_conv_status ON durable_runs(conversation_id, status, updated_at);
  CREATE INDEX IF NOT EXISTS durable_runs_active ON durable_runs(status);

  CREATE TABLE IF NOT EXISTS durable_timers (
    id              TEXT PRIMARY KEY,
    kind            TEXT NOT NULL,
    conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
    run_id          TEXT REFERENCES durable_runs(id) ON DELETE CASCADE,
    dedupe_key      TEXT UNIQUE,
    wake_at         INTEGER NOT NULL,
    status          TEXT NOT NULL DEFAULT 'pending',
    payload         TEXT NOT NULL,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS durable_timers_due ON durable_timers(status, wake_at);
  CREATE INDEX IF NOT EXISTS durable_timers_conv ON durable_timers(conversation_id, status);

  CREATE TABLE IF NOT EXISTS durable_signals (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    kind            TEXT NOT NULL,
    idempotency_key TEXT UNIQUE,
    payload         TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'pending',
    attempts        INTEGER NOT NULL DEFAULT 0,
    max_attempts    INTEGER NOT NULL DEFAULT 3,
    run_id          TEXT,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS durable_signals_conv ON durable_signals(conversation_id, status, created_at);

  CREATE TABLE IF NOT EXISTS run_events (
    seq             INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id          TEXT REFERENCES durable_runs(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    kind            TEXT NOT NULL,
    detail          TEXT,
    created_at      INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS run_events_run ON run_events(run_id, seq);
  CREATE INDEX IF NOT EXISTS run_events_conv ON run_events(conversation_id, seq);

  CREATE TABLE IF NOT EXISTS cli_session_grants (
    cli             TEXT NOT NULL,
    session_id      TEXT NOT NULL,
    grant_hash      TEXT NOT NULL,
    at              INTEGER NOT NULL,
    PRIMARY KEY (cli, session_id)
  );

  INSERT INTO durable_runs (id, conversation_id, status, phase, origin, checkpoint, resumes, clean, started_at, updated_at, ended_at)
    SELECT lower(hex(randomblob(16))), id, 'running', 'turns', 'user',
           json_object('resume', json_remove(json(resume), '$.resumes', '$.clean'), 'lang', json_extract(resume, '$.lang'),
                       'at', coalesce(json_extract(resume, '$.at'), 0)),
           coalesce(json_extract(resume, '$.resumes'), 0), coalesce(json_extract(resume, '$.clean'), 0),
           coalesce(json_extract(resume, '$.at'), 0), coalesce(json_extract(resume, '$.at'), 0), NULL
      FROM conversations WHERE resume IS NOT NULL AND json_valid(resume);
  UPDATE conversations SET resume = NULL WHERE resume IS NOT NULL;

  INSERT INTO durable_runs (id, conversation_id, status, phase, origin, checkpoint, resumes, clean, started_at, updated_at, ended_at)
    SELECT lower(hex(randomblob(16))), json_extract(s.tracking, '$.inFlight.chatId'), 'running', 'turns', 'schedule',
           json_object('tracking', json_object('sourceId', s.conversation_id, 'due', json_extract(s.tracking, '$.inFlight.due'),
                                               'attempt', coalesce(json_extract(s.tracking, '$.inFlight.attempt'), 0),
                                               'retries', json('true')),
                       'lang', s.lang, 'at', s.updated_at),
           0, 0, s.updated_at, s.updated_at, NULL
      FROM schedules s
     WHERE json_valid(s.tracking) AND json_extract(s.tracking, '$.inFlight.chatId') IS NOT NULL
       AND json_extract(s.tracking, '$.inFlight.due') IS NOT NULL
       AND EXISTS (SELECT 1 FROM conversations c WHERE c.id = json_extract(s.tracking, '$.inFlight.chatId'))
       AND NOT EXISTS (SELECT 1 FROM durable_runs r WHERE r.conversation_id = json_extract(s.tracking, '$.inFlight.chatId'));
  UPDATE schedules SET tracking = json_remove(tracking, '$.inFlight')
   WHERE json_valid(tracking) AND json_extract(tracking, '$.inFlight') IS NOT NULL;`,
  // 72: what an automation's fixed command found while its chat could not take it, kept with the automation for its
  // next try (`schedules.held_event`: the event and its source, as JSON, for the command the row names), across a
  // restart too, and gone with the automation, or once its command changes (`Store.saveSchedule()`).
  `ALTER TABLE schedules ADD COLUMN held_event TEXT;`,
  // 73: the signals delivered to a run, and its timers, found by it as the run ends (`durable_signals_run`,
  // `durable_timers_run`). Also what unreleased builds of 71 and 72 left in a development database, which those
  // migrations, applied there already, never make again: the table of Muse Code's session grants, and signals of a kind
  // no build reads any more (what a fixed command found, now kept with its automation).
  `CREATE INDEX IF NOT EXISTS durable_signals_run ON durable_signals(run_id, status);
  CREATE INDEX IF NOT EXISTS durable_timers_run ON durable_timers(run_id, status);
  CREATE TABLE IF NOT EXISTS cli_session_grants (
    cli             TEXT NOT NULL,
    session_id      TEXT NOT NULL,
    grant_hash      TEXT NOT NULL,
    at              INTEGER NOT NULL,
    PRIMARY KEY (cli, session_id)
  );
  DELETE FROM durable_signals WHERE kind NOT IN ('event_trigger', 'webhook', 'job_ended');`,
  // 74: the user's Stop holds the chat until they go on (`conversations.held_by_stop`: Harness Relay starts nothing there
  // by itself meanwhile, across a restart too), and an automation's own id (`schedules.made_id`, made when it is first
  // saved): the signals of one deleted and made again in its chat name the first, and are never sent to the second.
  `ALTER TABLE conversations ADD COLUMN held_by_stop INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE schedules ADD COLUMN made_id TEXT;
  UPDATE schedules SET made_id = lower(hex(randomblob(16))) WHERE made_id IS NULL;`,
  // 75: snapshot the sender thread's file permission on each agent-sent project message (`task_messages.from_permission`),
  // so cross-thread wakes enforce delegated authority isolation (`wakePermissionCeiling()`) even if the sender is later
  // escalated or deleted.
  `ALTER TABLE task_messages ADD COLUMN from_permission TEXT;`,
  // 76: evidence-bound task cards (`task_cards.evidence`: nullable JSON `TaskCardEvidence`), structured
  // cross-thread handoff metadata on project messages (`task_messages.handoff`: nullable JSON `TaskMessageHandoff`),
  // and optional per-member permission caps (`conversation_agents.permission`, `preset_agents.permission`).
  `ALTER TABLE task_cards ADD COLUMN evidence TEXT;
  ALTER TABLE task_messages ADD COLUMN handoff TEXT;
  ALTER TABLE conversation_agents ADD COLUMN permission TEXT;
  ALTER TABLE preset_agents ADD COLUMN permission TEXT;`,
  // 77: soft spending limits (`BudgetLimit`, JSON) on conversations, projects (`conversation_groups.task_budget`),
  // and automations (`schedules.budget`), plus `messages.schedule_id` (`schedules.made_id`) so cumulative
  // automation usage is tracked across both in-chat and new-chat runs.
  `ALTER TABLE conversations ADD COLUMN budget TEXT;
  ALTER TABLE conversation_groups ADD COLUMN task_budget TEXT;
  ALTER TABLE schedules ADD COLUMN budget TEXT;
  ALTER TABLE messages ADD COLUMN schedule_id TEXT;
  CREATE INDEX IF NOT EXISTS messages_by_schedule ON messages(schedule_id) WHERE schedule_id IS NOT NULL;`,
  // 78: optional per-account default member limits (`AgentLimits`, JSON, e.g. Claude Code's per-turn USD cap)
  // configured in Settings → Members and inherited when a member sets no override of its own.
  `ALTER TABLE provider_settings ADD COLUMN default_limits TEXT NOT NULL DEFAULT '';
  ALTER TABLE provider_accounts ADD COLUMN default_limits TEXT NOT NULL DEFAULT '';`,
  // 79: isolated side follow-up threads (whole-reply or selected-text) anchored to finished agent replies,
  // stored outside `messages` so they never enter the main conversation or become visible to teammates.
  `CREATE TABLE IF NOT EXISTS side_follow_up_threads (
    id               TEXT PRIMARY KEY,
    conversation_id  TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    message_id       TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    agent_id         TEXT NOT NULL,
    agent_name       TEXT NOT NULL,
    provider         TEXT NOT NULL,
    kind             TEXT NOT NULL CHECK (kind IN ('message', 'selection')),
    quote            TEXT,
    quote_occurrence INTEGER,
    session_id       TEXT,
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS side_follow_up_threads_by_conv ON side_follow_up_threads(conversation_id, created_at);
  CREATE INDEX IF NOT EXISTS side_follow_up_threads_by_msg ON side_follow_up_threads(message_id, created_at);

  CREATE TABLE IF NOT EXISTS side_follow_up_messages (
    id               TEXT PRIMARY KEY,
    thread_id        TEXT NOT NULL REFERENCES side_follow_up_threads(id) ON DELETE CASCADE,
    conversation_id  TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    seq              INTEGER NOT NULL,
    role             TEXT NOT NULL CHECK (role IN ('user', 'agent')),
    text             TEXT NOT NULL,
    attachments_json TEXT,
    status           TEXT NOT NULL,
    error            TEXT,
    created_at       INTEGER NOT NULL,
    duration_ms      INTEGER,
    cost_usd         REAL,
    input_tokens     INTEGER,
    output_tokens    INTEGER
  );
  CREATE INDEX IF NOT EXISTS side_follow_up_messages_by_thread ON side_follow_up_messages(thread_id, seq);
  CREATE INDEX IF NOT EXISTS side_follow_up_messages_by_conv ON side_follow_up_messages(conversation_id, thread_id, seq);`,
  // 80: default lead-review toggle for new tasks started in a project (`conversation_groups.task_lead_review`, 0/1).
  `ALTER TABLE conversation_groups ADD COLUMN task_lead_review INTEGER NOT NULL DEFAULT 0;`,
  // 81: special role of a conversation inside a project (`conversations.task_role`, e.g. 'discovery' for clarification chats).
  `ALTER TABLE conversations ADD COLUMN task_role TEXT;`,
  // 82: whether a discovery chat's default lead member automatically follows `settings.lead` (`conversation_agents.follows_lead`, 1/0/NULL).
  `ALTER TABLE conversation_agents ADD COLUMN follows_lead INTEGER;`,
  // 83: snapshot unattended provenance on agent-sent project messages (`task_messages.from_unattended`,
  // `task_messages.from_refuse_approvals`) so cross-thread wakes propagate unattended restrictions and
  // schedule budget attribution instead of escaping into interactive/full-access sibling threads.
  `ALTER TABLE task_messages ADD COLUMN from_unattended TEXT;
  ALTER TABLE task_messages ADD COLUMN from_refuse_approvals INTEGER NOT NULL DEFAULT 0;`,
  // 84: record autonomous reply attribution (`messages.autonomous`) for rolling 24h autonomous budget
  // accounting (excluding human interactive spend), plus schedule health gate (`consecutive_failures`)
  // and idle hibernation (`idle_runs`) counters.
  `ALTER TABLE messages ADD COLUMN autonomous INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX IF NOT EXISTS messages_autonomous_created ON messages(conversation_id, autonomous, created_at) WHERE autonomous = 1;
  CREATE INDEX IF NOT EXISTS messages_schedule_created ON messages(schedule_id, created_at) WHERE schedule_id IS NOT NULL;
  ALTER TABLE schedules ADD COLUMN consecutive_failures INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE schedules ADD COLUMN idle_runs INTEGER NOT NULL DEFAULT 0;`,
  // 85: record failed opening release attempts (`task_openings.last_error`, `task_openings.failed_at`) so a held
  // task whose automatic start failed surfaces in the board and For me to handle with a retry action instead of silently stalling.
  `ALTER TABLE task_openings ADD COLUMN last_error TEXT;
  ALTER TABLE task_openings ADD COLUMN failed_at INTEGER;`,
  // 86: durable unattended provenance on held `task_openings` rows so multi-dependency fan-in,
  //     startup `releaseAllOpenings()` retries, and mid-release restarts never drop unattended taint
  //     when an unattended upstream dependency settles before the opening is delivered.
  `ALTER TABLE task_openings ADD COLUMN unattended_source TEXT;
  ALTER TABLE task_openings ADD COLUMN refuse_approvals INTEGER NOT NULL DEFAULT 0;`,
  // 87: explicit reply-expectation contract (`expect-reply="yes"`) and wait-for cycle flag on project
  //     `<task-message>` rows so Harness Relay can auto-repair missed replies, break reply-wait cycles
  //     via hand-back (`task-reply-cycle`), and surface stalled unanswered requests on the board.
  `ALTER TABLE task_messages ADD COLUMN expect_reply INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE task_messages ADD COLUMN reply_cycle INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE task_messages ADD COLUMN reply_resolved_at INTEGER;
  CREATE INDEX IF NOT EXISTS task_messages_open_reply ON task_messages(group_id, from_conversation_id, to_conversation_id)
    WHERE expect_reply = 1 AND reply_resolved_at IS NULL;`,
  // 88: user-connected custom ACP-compatible harnesses (`custom_acp_harnesses`), persisted only after
  //     passing server-side automated ACP compatibility checks (`src/server/customAcpProbe.ts`).
  CUSTOM_ACP_HARNESSES_DDL,
  // 89: background project requirements-brief synthesis state (`ProjectBriefSynthesis`), keyed per discovery chat
  //     so synthesis continues after closing the dialog or leaving the screen and deep-linked notifications open
  //     the persisted draft directly for user review.
  `CREATE TABLE IF NOT EXISTS project_brief_syntheses (
    conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
    group_id        TEXT NOT NULL REFERENCES conversation_groups(id) ON DELETE CASCADE,
    data            TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS project_brief_syntheses_by_group ON project_brief_syntheses(group_id);`,
  // 90: whether an added member (built-in CLI, open agent, or custom ACP harness) is paused
  //     (`provider_settings.paused`, `custom_acp_harnesses.paused`, 0/1). Paused members keep their
  //     credentials and configuration intact but cannot speak in teams or be dispatched into new teams.
  `ALTER TABLE provider_settings ADD COLUMN paused INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE custom_acp_harnesses ADD COLUMN paused INTEGER NOT NULL DEFAULT 0;`,
  // 91: durable timer claim generation (`durable_timers.generation`) for ABA-safe claim firing,
  //     and card-answer provenance (`messages.card_answer`) so fixed/interactive command outputs
  //     posted from cards are excluded from "Approve for me" user-words evidence.
  `ALTER TABLE durable_timers ADD COLUMN generation INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE messages ADD COLUMN card_answer INTEGER;`,
  // 92: covering and partial indexes for hot conversation, message, notification, schedule, task card,
  //     CLI session and outbox queries (avoids repeated full-table scans during sidebar polling and turns).
  `CREATE INDEX IF NOT EXISTS conversations_by_group ON conversations(group_id);
  CREATE INDEX IF NOT EXISTS conversations_by_updated ON conversations(updated_at DESC);
  CREATE INDEX IF NOT EXISTS messages_conv_author_seq ON messages(conversation_id, author_kind, seq);
  CREATE INDEX IF NOT EXISTS messages_with_plan ON messages(conversation_id) WHERE plan IS NOT NULL;
  CREATE INDEX IF NOT EXISTS notifications_unread ON notifications(created_at DESC) WHERE read_at IS NULL;
  CREATE INDEX IF NOT EXISTS schedules_by_made ON schedules(made_id) WHERE made_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS schedules_by_last_chat ON schedules(last_chat_id) WHERE last_chat_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS task_cards_by_conversation ON task_cards(conversation_id) WHERE conversation_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS cli_sessions_by_created ON cli_sessions(created_at);
  CREATE INDEX IF NOT EXISTS outbox_by_status ON outbox(status);`,
  // 93: persisted background Ask-the-Project threads (`project_ask_threads`, `project_ask_messages`)
  //     and lead-addressed project messages (`task_messages.to_lead`, `task_messages.ask_id`) so
  //     questions to the lead member appear in Project Messages, keep answering after leaving the screen,
  //     and open in the right-hand side panel without ever entering or waking execution tasks.
  `ALTER TABLE task_messages ADD COLUMN to_lead INTEGER NOT NULL DEFAULT 0
    CHECK (to_lead IN (0, 1) AND (to_lead = 0 OR (to_conversation_id IS NULL AND to_user = 0)));
  ALTER TABLE task_messages ADD COLUMN ask_id TEXT;
  CREATE INDEX IF NOT EXISTS task_messages_ask ON task_messages(group_id, ask_id) WHERE ask_id IS NOT NULL;
  CREATE TABLE IF NOT EXISTS project_ask_threads (
    id            TEXT PRIMARY KEY,
    group_id      TEXT NOT NULL REFERENCES conversation_groups(id) ON DELETE CASCADE,
    message_id    TEXT NOT NULL,
    lead_provider TEXT NOT NULL,
    lead_name     TEXT NOT NULL,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS project_ask_threads_by_group ON project_ask_threads(group_id, updated_at);
  CREATE INDEX IF NOT EXISTS project_ask_threads_by_message ON project_ask_threads(message_id);
  CREATE TABLE IF NOT EXISTS project_ask_messages (
    id                   TEXT PRIMARY KEY,
    thread_id            TEXT NOT NULL REFERENCES project_ask_threads(id) ON DELETE CASCADE,
    group_id             TEXT NOT NULL REFERENCES conversation_groups(id) ON DELETE CASCADE,
    seq                  INTEGER NOT NULL,
    role                 TEXT NOT NULL CHECK (role IN ('user', 'agent')),
    text                 TEXT NOT NULL,
    status               TEXT NOT NULL CHECK (status IN ('streaming', 'done', 'error', 'aborted')),
    error                TEXT,
    suggested_tasks_json TEXT,
    suggested_adjustment_json TEXT,
    created_at           INTEGER NOT NULL,
    duration_ms          INTEGER,
    cost_usd             REAL,
    input_tokens         INTEGER,
    output_tokens        INTEGER
  );
  CREATE INDEX IF NOT EXISTS project_ask_messages_by_thread ON project_ask_messages(thread_id, seq);
  CREATE INDEX IF NOT EXISTS project_ask_messages_by_group ON project_ask_messages(group_id, thread_id, seq);`,
  // 94: per-turn loopback tool-output compaction proxy metrics (`ChatMessage.meta.compaction`, JSON).
  `ALTER TABLE messages ADD COLUMN compaction TEXT;`,
  // 95: persisted global Ask-the-Lead background Q&A (`workspace_ask_state`, `workspace_ask_messages`)
  //     and global workspace-ask notifications (`conversation_id IS NULL AND group_id IS NULL` for
  //     `kind IN ('workspaceAsk', 'workspaceAskError')`) so Ask the Lead runs in the background, survives
  //     closing the side panel or reloading, and notifies the user when the lead member finishes.
  `CREATE TABLE IF NOT EXISTS workspace_ask_state (
    id            INTEGER PRIMARY KEY CHECK (id = 1),
    lead_provider TEXT NOT NULL,
    lead_name     TEXT NOT NULL,
    updated_at    INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS workspace_ask_messages (
    id            TEXT PRIMARY KEY,
    seq           INTEGER NOT NULL,
    role          TEXT NOT NULL CHECK (role IN ('user', 'agent')),
    text          TEXT NOT NULL,
    status        TEXT NOT NULL CHECK (status IN ('streaming', 'done', 'error', 'aborted')),
    error         TEXT,
    routes_json   TEXT,
    created_at    INTEGER NOT NULL,
    duration_ms   INTEGER,
    cost_usd      REAL,
    input_tokens  INTEGER,
    output_tokens INTEGER
  );
  CREATE INDEX IF NOT EXISTS workspace_ask_messages_by_seq ON workspace_ask_messages(seq);
  CREATE TABLE notifications_v95 (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
    group_id        TEXT REFERENCES conversation_groups(id) ON DELETE CASCADE,
    kind            TEXT NOT NULL,
    agent           TEXT,
    text            TEXT,
    created_at      INTEGER NOT NULL,
    read_at         INTEGER,
    CHECK (
      ((conversation_id IS NOT NULL) != (group_id IS NOT NULL))
      OR (conversation_id IS NULL AND group_id IS NULL AND kind IN ('workspaceAsk', 'workspaceAskError'))
    )
  );
  INSERT INTO notifications_v95 (id, conversation_id, group_id, kind, agent, text, created_at, read_at)
    SELECT id, conversation_id, group_id, kind, agent, text, created_at, read_at FROM notifications;
  DROP TABLE notifications;
  ALTER TABLE notifications_v95 RENAME TO notifications;
  CREATE INDEX notifications_by_conversation ON notifications(conversation_id);
  CREATE INDEX notifications_by_group ON notifications(group_id);
  CREATE INDEX notifications_unread ON notifications(created_at DESC) WHERE read_at IS NULL;`,
  // 96: user-uploaded files and folders on global Ask-the-Lead messages (`WorkspaceAskMessage.attachments`, JSON).
  `ALTER TABLE workspace_ask_messages ADD COLUMN attachments_json TEXT;`,
  // 97: user-uploaded files and folders on Ask-the-Project messages (`ProjectAskMessage.attachments`, JSON).
  `ALTER TABLE project_ask_messages ADD COLUMN attachments_json TEXT;`,
  // 98: memory lifecycle, retention clock, review proposals, and lexical index keys (RFC-001).
  `ALTER TABLE memories ADD COLUMN seq INTEGER;
  UPDATE memories SET seq = rowid WHERE seq IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS memories_seq ON memories(seq);
  ALTER TABLE memories ADD COLUMN terms_len INTEGER;
  ALTER TABLE memories ADD COLUMN archived_at INTEGER;
  UPDATE memories SET archived_at = CAST(strftime('%s','now') AS INTEGER) * 1000 WHERE state = 'archived' AND archived_at IS NULL;
  ALTER TABLE memories ADD COLUMN proposed_op TEXT;
  ALTER TABLE memories ADD COLUMN proposed_by TEXT;
  ALTER TABLE memories ADD COLUMN proposed_reason TEXT;
  ALTER TABLE memories ADD COLUMN proposed_at INTEGER;
  CREATE INDEX IF NOT EXISTS memories_live ON memories(state, pinned, cwd);
  CREATE INDEX IF NOT EXISTS memories_archived ON memories(archived_at) WHERE state = 'archived';
  CREATE INDEX IF NOT EXISTS memories_proposed ON memories(proposed_at) WHERE proposed_op IS NOT NULL;`,
  // 99: reply clocks, wake reasons, and per-session task board snapshots for `<task_delta>` (RFC-002).
  `ALTER TABLE task_messages ADD COLUMN reply_timed_out_at INTEGER;
  ALTER TABLE task_messages ADD COLUMN reply_timeout_handed_at INTEGER;
  ALTER TABLE task_messages ADD COLUMN reminder_of INTEGER;
  ALTER TABLE durable_runs ADD COLUMN wake_reasons TEXT;
  CREATE INDEX IF NOT EXISTS durable_runs_wakes ON durable_runs(conversation_id, origin, started_at);
  CREATE TABLE IF NOT EXISTS agent_task_views (
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    agent_id        TEXT NOT NULL,
    group_id        TEXT NOT NULL,
    digest          TEXT NOT NULL,
    view            TEXT NOT NULL,
    updated_at      INTEGER NOT NULL,
    PRIMARY KEY (conversation_id, agent_id)
  );`,
  // 100: deterministic quiet runs and once-per-failure alert deduplication (RFC-003).
  `ALTER TABLE messages ADD COLUMN silent TEXT;
  CREATE TABLE IF NOT EXISTS alert_dedupe (
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    channel         TEXT NOT NULL,
    key             TEXT NOT NULL,
    first_at        INTEGER NOT NULL,
    last_at         INTEGER NOT NULL,
    count           INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (conversation_id, channel)
  );`,
  // 101: P1 M4 scope normalization & group_id, M1b optional local memory embeddings.
  `ALTER TABLE memories ADD COLUMN normalized_cwd TEXT;
  ALTER TABLE memories ADD COLUMN group_id TEXT;
  CREATE INDEX IF NOT EXISTS memories_norm_cwd ON memories(normalized_cwd) WHERE normalized_cwd IS NOT NULL;
  CREATE INDEX IF NOT EXISTS memories_group ON memories(group_id) WHERE group_id IS NOT NULL;
  CREATE TABLE IF NOT EXISTS memory_embeddings (
    note_id    TEXT PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,
    model      TEXT NOT NULL,
    dim        INTEGER NOT NULL,
    vector     TEXT NOT NULL,
    text_hash  TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );`,
  // 102: P1 Wave 4 — M3 tidy audit log, B1 project working state ledger, B11 restart-surviving expired approvals.
  `CREATE TABLE IF NOT EXISTS memory_tidy_runs (
    id           TEXT PRIMARY KEY,
    started_at   INTEGER NOT NULL,
    ended_at     INTEGER NOT NULL,
    auto         INTEGER NOT NULL DEFAULT 0,
    dry_run      INTEGER NOT NULL DEFAULT 0,
    scanned      INTEGER NOT NULL DEFAULT 0,
    rule_deduped INTEGER NOT NULL DEFAULT 0,
    near_deduped INTEGER NOT NULL DEFAULT 0,
    llm_called   INTEGER NOT NULL DEFAULT 0,
    applied      INTEGER NOT NULL DEFAULT 0,
    summary      TEXT,
    error        TEXT
  );
  CREATE INDEX IF NOT EXISTS memory_tidy_runs_started ON memory_tidy_runs(started_at DESC);
  CREATE TABLE IF NOT EXISTS project_ledger (
    id              TEXT PRIMARY KEY,
    group_id        TEXT NOT NULL REFERENCES conversation_groups(id) ON DELETE CASCADE,
    category        TEXT NOT NULL CHECK (category IN ('constraint', 'decision', 'open_question', 'correction')),
    text            TEXT NOT NULL,
    state           TEXT NOT NULL CHECK (state IN ('active', 'pending', 'archived')),
    author          TEXT NOT NULL,
    conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
    message_id      TEXT,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS project_ledger_group_state ON project_ledger(group_id, state, updated_at DESC);
  CREATE TABLE IF NOT EXISTS expired_approvals (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    message_id      TEXT NOT NULL,
    part_idx        INTEGER NOT NULL,
    tool_name       TEXT NOT NULL,
    summary         TEXT NOT NULL,
    created_at      INTEGER NOT NULL,
    expired_at      INTEGER NOT NULL,
    dismissed_at    INTEGER
  );
  CREATE INDEX IF NOT EXISTS expired_approvals_active ON expired_approvals(conversation_id, dismissed_at) WHERE dismissed_at IS NULL;`,
  // 103: P2 Wave 5 — M6 memory kind & expires_at, B13 detached background_jobs tracking.
  `ALTER TABLE memories ADD COLUMN kind TEXT;
  ALTER TABLE memories ADD COLUMN expires_at INTEGER;
  CREATE INDEX IF NOT EXISTS memories_expires ON memories(expires_at) WHERE state = 'active' AND expires_at IS NOT NULL;
  CREATE TABLE IF NOT EXISTS background_jobs (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    message_id      TEXT NOT NULL,
    agent_id        TEXT NOT NULL,
    name            TEXT NOT NULL,
    pid             INTEGER,
    status_file     TEXT NOT NULL,
    output_file     TEXT NOT NULL,
    cwd             TEXT NOT NULL,
    wake            INTEGER NOT NULL DEFAULT 1,
    detached        INTEGER NOT NULL DEFAULT 0,
    started_at      INTEGER NOT NULL,
    status          TEXT NOT NULL,
    exit_code       INTEGER,
    ended_at        INTEGER
  );
  CREATE INDEX IF NOT EXISTS background_jobs_status ON background_jobs(status, started_at DESC);`,
  // 104: restart-resume count, request language, and recovery notices on persisted Ask-the-Lead,
  // Ask-the-Project, and private side follow-up messages so interrupted runs auto-resume safely after restart.
  `ALTER TABLE workspace_ask_messages ADD COLUMN resumes INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE workspace_ask_messages ADD COLUMN lang TEXT;
  ALTER TABLE workspace_ask_messages ADD COLUMN notices_json TEXT;
  ALTER TABLE project_ask_messages ADD COLUMN resumes INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE project_ask_messages ADD COLUMN lang TEXT;
  ALTER TABLE project_ask_messages ADD COLUMN notices_json TEXT;
  ALTER TABLE side_follow_up_messages ADD COLUMN resumes INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE side_follow_up_messages ADD COLUMN lang TEXT;
  ALTER TABLE side_follow_up_messages ADD COLUMN notices_json TEXT;`,
  // 105: additional project folders (`conversation_groups.task_extra_roots`, JSON array of repo roots shared by all project tasks).
  `ALTER TABLE conversation_groups ADD COLUMN task_extra_roots TEXT;
  DROP TRIGGER IF EXISTS task_updated_group;
  CREATE TRIGGER task_updated_group AFTER UPDATE OF name, task_goal, task_root, task_extra_roots, task_plan ON conversation_groups
  WHEN OLD.task_since IS NOT NULL AND NEW.task_since IS NOT NULL
    AND (OLD.name IS NOT NEW.name OR OLD.task_goal IS NOT NEW.task_goal OR OLD.task_root IS NOT NEW.task_root OR OLD.task_extra_roots IS NOT NEW.task_extra_roots OR OLD.task_plan IS NOT NEW.task_plan)
  BEGIN ${touchProject('NEW.id')} END;`,
  // 106: project shares (multi-page secret gists stored alongside conversation shares in `shares`).
  `ALTER TABLE shares ADD COLUMN kind TEXT NOT NULL DEFAULT 'conversation';
  ALTER TABLE shares ADD COLUMN group_id TEXT;
  ALTER TABLE shares ADD COLUMN tasks INTEGER NOT NULL DEFAULT 0;`,
  // 107: pinning for projects & groups (`conversation_groups.pinned_at`, `pin_position`),
  // independent project ordering (`conversation_groups.task_position`), and manual sidebar ordering
  // for conversations (`conversations.pin_position`, `conversations.sort_order`).
  `ALTER TABLE conversation_groups ADD COLUMN pinned_at INTEGER;
  ALTER TABLE conversation_groups ADD COLUMN pin_position INTEGER;
  ALTER TABLE conversation_groups ADD COLUMN task_position INTEGER;
  ALTER TABLE conversations ADD COLUMN pin_position INTEGER;
  ALTER TABLE conversations ADD COLUMN sort_order INTEGER;
  UPDATE conversations
  SET pin_position = (
    SELECT COUNT(*) FROM conversations c2
    WHERE c2.pinned_at IS NOT NULL
      AND (c2.pinned_at > conversations.pinned_at OR (c2.pinned_at = conversations.pinned_at AND c2.id < conversations.id))
  )
  WHERE pinned_at IS NOT NULL;
  UPDATE conversation_groups
  SET task_position = (
    SELECT COUNT(*) FROM conversation_groups g2
    WHERE g2.task_since IS NOT NULL
      AND (g2.task_since > conversation_groups.task_since OR (g2.task_since = conversation_groups.task_since AND g2.id < conversation_groups.id))
  )
  WHERE task_since IS NOT NULL;`,
  // 108: cross-project links, shared ledger visibility flag, and Lead-to-Lead cross-project relays.
  `ALTER TABLE project_ledger ADD COLUMN shared INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE IF NOT EXISTS project_links (
    id            TEXT PRIMARY KEY,
    from_group_id TEXT NOT NULL REFERENCES conversation_groups(id) ON DELETE CASCADE,
    to_group_id   TEXT NOT NULL REFERENCES conversation_groups(id) ON DELETE CASCADE,
    relation      TEXT NOT NULL CHECK (relation IN ('depends-on', 'peer', 'reference')),
    note          TEXT NOT NULL DEFAULT '',
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL,
    CHECK (from_group_id <> to_group_id)
  );
  CREATE INDEX IF NOT EXISTS project_links_from ON project_links(from_group_id);
  CREATE INDEX IF NOT EXISTS project_links_to ON project_links(to_group_id);
  CREATE UNIQUE INDEX IF NOT EXISTS project_links_pair ON project_links(MIN(from_group_id, to_group_id), MAX(from_group_id, to_group_id));
  CREATE TABLE IF NOT EXISTS project_relays (
    id                  TEXT PRIMARY KEY,
    thread_id           TEXT NOT NULL,
    from_group_id       TEXT NOT NULL REFERENCES conversation_groups(id) ON DELETE CASCADE,
    from_group_name     TEXT NOT NULL,
    to_group_id         TEXT NOT NULL REFERENCES conversation_groups(id) ON DELETE CASCADE,
    to_group_name       TEXT NOT NULL,
    intent              TEXT NOT NULL CHECK (intent IN ('question', 'notice', 'request')),
    origin              TEXT NOT NULL CHECK (origin IN ('user', 'lead', 'task', 'system')),
    source_thread_id    TEXT,
    source_thread_title TEXT,
    source_agent_name   TEXT,
    from_permission     TEXT NOT NULL DEFAULT 'read-only',
    hop                 INTEGER NOT NULL DEFAULT 0,
    chain_json          TEXT NOT NULL DEFAULT '[]',
    text                TEXT NOT NULL,
    status              TEXT NOT NULL CHECK (status IN ('pending_send', 'answering', 'answered', 'proposed', 'delivered', 'handed_back', 'dismissed', 'failed')),
    reply_text          TEXT,
    adjustment_version  TEXT,
    hand_back_reason    TEXT,
    error               TEXT,
    hidden              INTEGER NOT NULL DEFAULT 0,
    created_at          INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL,
    answered_at         INTEGER
  );
  CREATE INDEX IF NOT EXISTS project_relays_from ON project_relays(from_group_id, updated_at DESC);
  CREATE INDEX IF NOT EXISTS project_relays_to ON project_relays(to_group_id, updated_at DESC);
  CREATE INDEX IF NOT EXISTS project_relays_thread ON project_relays(thread_id, created_at ASC);`,
  // 109: persisted read-only cross-project relay suggestions on Ask-the-Project lead replies.
  `ALTER TABLE project_ask_messages ADD COLUMN suggested_relays_json TEXT;`,
  // 110: restart auto-resume tracking on cross-project relays (`project_relays.resumes`, `lang`).
  `ALTER TABLE project_relays ADD COLUMN resumes INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE project_relays ADD COLUMN lang TEXT;`,
  // 111: technical explanation depth override on conversations (`conversations.tech_depth`) and
  // projects (`conversation_groups.task_tech_depth`): `plain` | `balanced` | `technical`, NULL = inherit.
  `ALTER TABLE conversations ADD COLUMN tech_depth TEXT;
   ALTER TABLE conversation_groups ADD COLUMN task_tech_depth TEXT;`,
  // 112: universal workspace operations primitives: Action Guard rules, Inbound Channels, and Ops Audit Log.
  `CREATE TABLE IF NOT EXISTS action_guard_rules (
     id           TEXT PRIMARY KEY,
     tool_pattern TEXT NOT NULL,
     label        TEXT NOT NULL,
     reason       TEXT NOT NULL,
     tier         TEXT NOT NULL DEFAULT 'send',
     enabled      INTEGER NOT NULL DEFAULT 1,
     created_at   INTEGER NOT NULL,
     updated_at   INTEGER NOT NULL
   );
   CREATE INDEX IF NOT EXISTS action_guard_rules_enabled ON action_guard_rules(enabled, updated_at);
   CREATE TABLE IF NOT EXISTS inbound_channels (
     id                     TEXT PRIMARY KEY,
     kind                   TEXT NOT NULL,
     name                   TEXT NOT NULL,
     secret_hash            TEXT NOT NULL,
     event_filter           TEXT NOT NULL DEFAULT '',
     prompt_template        TEXT NOT NULL DEFAULT '',
     target_conversation_id TEXT,
     target_group_id        TEXT,
     enabled                INTEGER NOT NULL DEFAULT 1,
     event_count            INTEGER NOT NULL DEFAULT 0,
     last_event_at          INTEGER,
     created_at             INTEGER NOT NULL,
     updated_at             INTEGER NOT NULL
   );
   CREATE INDEX IF NOT EXISTS inbound_channels_enabled ON inbound_channels(enabled, updated_at);
   CREATE TABLE IF NOT EXISTS ops_audit_log (
     id              TEXT PRIMARY KEY,
     category        TEXT NOT NULL,
     action          TEXT NOT NULL,
     summary         TEXT NOT NULL,
     actor           TEXT NOT NULL,
     conversation_id TEXT,
     created_at      INTEGER NOT NULL
   );
   CREATE INDEX IF NOT EXISTS ops_audit_log_created ON ops_audit_log(created_at DESC);`,
  // 113: Experience Distillation (periodic skill dreaming: distilled skills, versions, proto-patterns, dream runs, digests).
  `CREATE TABLE IF NOT EXISTS experience_skills (
     id               TEXT PRIMARY KEY,
     slug             TEXT NOT NULL,
     name             TEXT NOT NULL,
     description      TEXT NOT NULL,
     when_to_use      TEXT NOT NULL,
     do_not_use_when  TEXT NOT NULL,
     body             TEXT NOT NULL,
     scope            TEXT NOT NULL,
     cwd              TEXT,
     normalized_cwd   TEXT,
     state            TEXT NOT NULL,
     skill_path       TEXT,
     content_hash     TEXT,
     user_edited      INTEGER NOT NULL DEFAULT 0,
     evidence_count   INTEGER NOT NULL DEFAULT 0,
     evidence_json    TEXT NOT NULL DEFAULT '[]',
     shadow_eval_json TEXT,
     telemetry_json   TEXT NOT NULL DEFAULT '{}',
     proposal_json    TEXT,
     current_version  INTEGER NOT NULL DEFAULT 1,
     declined_reason  TEXT,
     created_at       INTEGER NOT NULL,
     updated_at       INTEGER NOT NULL,
     archived_at      INTEGER
   );
   CREATE INDEX IF NOT EXISTS experience_skills_state ON experience_skills(state, updated_at DESC);
   CREATE INDEX IF NOT EXISTS experience_skills_scope ON experience_skills(scope, normalized_cwd);
   CREATE TABLE IF NOT EXISTS experience_skill_versions (
     id              TEXT PRIMARY KEY,
     skill_id        TEXT NOT NULL,
     version         INTEGER NOT NULL,
     name            TEXT NOT NULL,
     description     TEXT NOT NULL,
     when_to_use     TEXT NOT NULL,
     do_not_use_when TEXT NOT NULL,
     body            TEXT NOT NULL,
     content_hash    TEXT NOT NULL,
     author          TEXT NOT NULL,
     reason          TEXT,
     created_at      INTEGER NOT NULL
   );
   CREATE INDEX IF NOT EXISTS experience_skill_versions_skill ON experience_skill_versions(skill_id, version DESC);
   CREATE TABLE IF NOT EXISTS experience_patterns (
     id             TEXT PRIMARY KEY,
     title          TEXT NOT NULL,
     summary        TEXT NOT NULL,
     scope          TEXT NOT NULL,
     cwd            TEXT,
     normalized_cwd TEXT,
     evidence_count INTEGER NOT NULL DEFAULT 1,
     evidence_json  TEXT NOT NULL DEFAULT '[]',
     state          TEXT NOT NULL,
     created_at     INTEGER NOT NULL,
     updated_at     INTEGER NOT NULL,
     last_seen_at   INTEGER NOT NULL
   );
   CREATE INDEX IF NOT EXISTS experience_patterns_state ON experience_patterns(state, last_seen_at DESC);
   CREATE TABLE IF NOT EXISTS experience_dream_runs (
     id               TEXT PRIMARY KEY,
     started_at       INTEGER NOT NULL,
     ended_at         INTEGER NOT NULL,
     auto             INTEGER NOT NULL DEFAULT 0,
     dry_run          INTEGER NOT NULL DEFAULT 0,
     scanned_chats    INTEGER NOT NULL DEFAULT 0,
     scanned_outside  INTEGER NOT NULL DEFAULT 0,
     scanned_memories INTEGER NOT NULL DEFAULT 0,
     observed         INTEGER NOT NULL DEFAULT 0,
     created          INTEGER NOT NULL DEFAULT 0,
     auto_refined     INTEGER NOT NULL DEFAULT 0,
     proposed_refines INTEGER NOT NULL DEFAULT 0,
     retired          INTEGER NOT NULL DEFAULT 0,
     shadow_blocked   INTEGER NOT NULL DEFAULT 0,
     summary          TEXT,
     error            TEXT
   );
   CREATE INDEX IF NOT EXISTS experience_dream_runs_started ON experience_dream_runs(started_at DESC);
   CREATE TABLE IF NOT EXISTS experience_digests (
     source_key     TEXT PRIMARY KEY,
     source_kind    TEXT NOT NULL,
     source_id      TEXT NOT NULL,
     title          TEXT NOT NULL,
     cwd            TEXT,
     normalized_cwd TEXT,
     digest_text    TEXT NOT NULL,
     source_updated INTEGER NOT NULL,
     created_at     INTEGER NOT NULL
   );
   CREATE INDEX IF NOT EXISTS experience_digests_updated ON experience_digests(source_updated DESC);`,
  // 114: multi-thread global Ask-the-Lead (`workspace_ask_threads`, `workspace_ask_messages.thread_id`)
  //      so the home/sidebar Ask-the-Lead panel supports multiple independent Q&A threads, in-panel
  //      history switching, and deleting individual threads (mirroring `project_ask_threads`).
  `CREATE TABLE IF NOT EXISTS workspace_ask_threads (
    id            TEXT PRIMARY KEY,
    lead_provider TEXT NOT NULL,
    lead_name     TEXT NOT NULL,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS workspace_ask_threads_by_updated ON workspace_ask_threads(updated_at DESC);
  INSERT INTO workspace_ask_threads (id, lead_provider, lead_name, created_at, updated_at)
    SELECT
      'default',
      COALESCE((SELECT lead_provider FROM workspace_ask_state WHERE id = 1), 'claude'),
      COALESCE((SELECT lead_name FROM workspace_ask_state WHERE id = 1), 'Claude Code'),
      MIN(created_at),
      MAX(COALESCE((SELECT updated_at FROM workspace_ask_state WHERE id = 1), 0), MAX(created_at))
    FROM workspace_ask_messages
    HAVING COUNT(*) > 0;
  CREATE TABLE workspace_ask_messages_v114 (
    id               TEXT PRIMARY KEY,
    thread_id        TEXT NOT NULL REFERENCES workspace_ask_threads(id) ON DELETE CASCADE,
    seq              INTEGER NOT NULL,
    role             TEXT NOT NULL CHECK (role IN ('user', 'agent')),
    text             TEXT NOT NULL,
    attachments_json TEXT,
    status           TEXT NOT NULL CHECK (status IN ('streaming', 'done', 'error', 'aborted')),
    error            TEXT,
    notices_json     TEXT,
    routes_json      TEXT,
    resumes          INTEGER NOT NULL DEFAULT 0,
    lang             TEXT,
    created_at       INTEGER NOT NULL,
    duration_ms      INTEGER,
    cost_usd         REAL,
    input_tokens     INTEGER,
    output_tokens    INTEGER
  );
  INSERT INTO workspace_ask_messages_v114 (
    id, thread_id, seq, role, text, attachments_json, status, error, notices_json, routes_json,
    resumes, lang, created_at, duration_ms, cost_usd, input_tokens, output_tokens
  )
    SELECT
      id, 'default', seq, role, text, attachments_json, status, error, notices_json, routes_json,
      resumes, lang, created_at, duration_ms, cost_usd, input_tokens, output_tokens
    FROM workspace_ask_messages;
  DROP TABLE workspace_ask_messages;
  ALTER TABLE workspace_ask_messages_v114 RENAME TO workspace_ask_messages;
  CREATE INDEX IF NOT EXISTS workspace_ask_messages_by_thread ON workspace_ask_messages(thread_id, seq);
  DROP TABLE IF EXISTS workspace_ask_state;`,
  // 115: Labs Proactive assistant — waiting/answered items (never storing raw screenshots),
  //      implicit/explicit feedback events, and local EMA threshold calibration buckets.
  `CREATE TABLE IF NOT EXISTS proactive_items (
    id TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    trigger_kind TEXT NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    dimensions_json TEXT NOT NULL,
    evidence TEXT NOT NULL,
    app_category TEXT NOT NULL,
    body TEXT,
    prompt TEXT,
    route_json TEXT,
    delivery_level INTEGER NOT NULL,
    state TEXT NOT NULL,
    conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
    read_at INTEGER,
    answered_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_proactive_items_state_created ON proactive_items(state, created_at DESC);
  CREATE TABLE IF NOT EXISTS proactive_feedback (
    id TEXT PRIMARY KEY,
    item_id TEXT,
    created_at INTEGER NOT NULL,
    app_category TEXT NOT NULL,
    kind TEXT NOT NULL,
    primary_dimension TEXT NOT NULL,
    event_type TEXT NOT NULL,
    dwell_ms INTEGER,
    reason TEXT,
    digested_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_proactive_feedback_created ON proactive_feedback(created_at DESC);
  CREATE TABLE IF NOT EXISTS proactive_calibration (
    bucket_key TEXT PRIMARY KEY,
    sample_count INTEGER NOT NULL,
    ema_score REAL NOT NULL,
    context_weight REAL NOT NULL,
    updated_at INTEGER NOT NULL
  );`,
  // 116: External bots (Remote MCP + OAuth 2.1 + Outbound Webhooks): provenance columns and client/token/OAuth tables.
  `ALTER TABLE conversations ADD COLUMN bot_source TEXT;
  ALTER TABLE conversation_groups ADD COLUMN bot_source TEXT;
  CREATE TABLE IF NOT EXISTS external_bot_clients (
    id                 TEXT PRIMARY KEY,
    name               TEXT NOT NULL,
    preset             TEXT NOT NULL DEFAULT 'custom',
    redirect_uris_json TEXT NOT NULL DEFAULT '[]',
    scope              TEXT NOT NULL DEFAULT 'read',
    webhook_url        TEXT,
    webhook_secret_key TEXT,
    created_at         INTEGER NOT NULL,
    last_used_at       INTEGER,
    revoked_at         INTEGER
  );
  CREATE TABLE IF NOT EXISTS external_bot_tokens (
    id          TEXT PRIMARY KEY,
    client_id   TEXT NOT NULL REFERENCES external_bot_clients(id) ON DELETE CASCADE,
    token_hash  TEXT NOT NULL UNIQUE,
    scope       TEXT NOT NULL,
    created_at  INTEGER NOT NULL,
    expires_at  INTEGER,
    last_used_at INTEGER,
    revoked_at  INTEGER
  );
  CREATE INDEX IF NOT EXISTS external_bot_tokens_client ON external_bot_tokens(client_id);
  CREATE TABLE IF NOT EXISTS external_bot_oauth_codes (
    code_hash      TEXT PRIMARY KEY,
    client_id      TEXT NOT NULL REFERENCES external_bot_clients(id) ON DELETE CASCADE,
    redirect_uri   TEXT NOT NULL,
    scope          TEXT NOT NULL,
    code_challenge TEXT NOT NULL,
    created_at     INTEGER NOT NULL,
    expires_at     INTEGER NOT NULL,
    used_at        INTEGER
  );
  CREATE TABLE IF NOT EXISTS external_bot_oauth_pending (
    request_id     TEXT PRIMARY KEY,
    client_id      TEXT NOT NULL REFERENCES external_bot_clients(id) ON DELETE CASCADE,
    redirect_uri   TEXT NOT NULL,
    scope          TEXT NOT NULL,
    state          TEXT,
    code_challenge TEXT NOT NULL,
    created_at     INTEGER NOT NULL,
    expires_at     INTEGER NOT NULL
  );`,
];

/**
 * The migrations of the model backends and what followed them (now 22–26) had other numbers in builds
 * that were never released: first 19–22, before the accounts (today's 19 and 20) and several working
 * directories (21) came in, then 21–25 once the accounts had. A data folder those builds migrated
 * holds today's 22 onwards as far as it went, but has never had today's 21, nor 19 and 20 when it has
 * no `provider_accounts`. Told by what it has (`model_backends`) and lacks (`conversations.extra_cwds`),
 * it gets those, and its version goes up by as many, so that the migrations after what it holds run on
 * it as on any other (their SQL is as it was in those builds). Returns its version then.
 */
function repairEarlyNumbering(db: Database, version: number): number {
  if (version < 19 || version > 25) return version;
  const has = (sql: string) => Boolean(db.prepare(sql).get());
  const early =
    has("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'model_backends'") &&
    !has("SELECT 1 FROM pragma_table_info('conversations') WHERE name = 'extra_cwds'");
  if (!early) return version;
  // With the accounts, the model backends were 21–25; before them, 19–22.
  const accounts = has("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'provider_accounts'");
  if (accounts ? version < 21 : version > 22) return version;
  const missing = accounts ? [20] : [18, 19, 20];
  transaction(db, () => {
    for (const i of missing) db.exec(MIGRATIONS[i]!);
    db.exec(`PRAGMA user_version = ${version + missing.length}`);
  });
  return version + missing.length;
}

/**
 * On the `feat/local-meeting-notes` branch before `main`'s migration 62 (`messages.ui_reply`) was
 * merged in, the `meetings` migration had number 62 (now 63). A data folder migrated by that build
 * has `meetings` at `user_version = 62` (or `>= 63` if it later ran the idempotent `CREATE TABLE IF
 * NOT EXISTS meetings` at 63) without `messages.ui_reply`. Add the missing column and advance the
 * version to at least 63 so subsequent migrations run normally.
 */
function repairEarlyMeetingsNumbering(db: Database, version: number): number {
  if (version < 62) return version;
  const has = (sql: string) => Boolean(db.prepare(sql).get());
  const missingUiReply =
    has("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meetings'") &&
    !has("SELECT 1 FROM pragma_table_info('messages') WHERE name = 'ui_reply'");
  if (!missingUiReply) return version;
  const nextVersion = Math.max(version, 63);
  transaction(db, () => {
    db.exec(MIGRATIONS[61]!);
    if (nextVersion !== version) db.exec(`PRAGMA user_version = ${nextVersion}`);
  });
  return nextVersion;
}

/**
 * Unreleased feature branches (for example `labs-proactive`, which added `proactive_items` at
 * version 88 before PR #385 merged `custom_acp_harnesses` at version 88) can leave a data folder
 * at `user_version >= 88` without the `custom_acp_harnesses` table. Ensure the table exists before
 * running any later migrations, keeping `user_version` and every other table intact.
 */
function repairMissingCustomAcpTable(db: Database, version: number): number {
  if (version < 88) return version;
  const hasTable = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'custom_acp_harnesses'").get());
  if (hasTable) return version;
  transaction(db, () => {
    db.exec(CUSTOM_ACP_HARNESSES_DDL);
    // Databases already at version >= 90 will not replay migration 90, so bring the recreated table up to its schema-90 shape.
    if (version >= 90) db.exec('ALTER TABLE custom_acp_harnesses ADD COLUMN paused INTEGER NOT NULL DEFAULT 0;');
  });
  return version;
}

/**
 * On the `harness-improvements-v2` branch before `main`'s migration 97 (`project_ask_messages.attachments_json`)
 * was merged in, migrations 98–103 had numbers 97–102. A data folder migrated by that build already has
 * `memories.seq` (and up through `memories.kind` / `background_jobs` at version 102) without
 * `project_ask_messages.attachments_json`. Apply migration 97 and advance `user_version` by 1 so the
 * remaining migrations (if any) run without replaying an already-applied step.
 */
function repairEarlyHarnessImprovementsNumbering(db: Database, version: number): number {
  if (version < 97 || version > 102) return version;
  const has = (sql: string) => Boolean(db.prepare(sql).get());
  const early =
    has("SELECT 1 FROM pragma_table_info('memories') WHERE name = 'seq'") &&
    !has("SELECT 1 FROM pragma_table_info('project_ask_messages') WHERE name = 'attachments_json'");
  if (!early) return version;
  const nextVersion = version + 1;
  transaction(db, () => {
    db.exec(MIGRATIONS[96]!);
    db.exec(`PRAGMA user_version = ${nextVersion}`);
  });
  return nextVersion;
}

/**
 * On the `cross-project-communication` branch before `main`'s migration 107 (sidebar pinning and
 * manual ordering columns) was merged in, the cross-project migration had number 107 (now 108).
 * A data folder migrated by that earlier build is at `user_version = 107` with `project_ledger.shared`
 * (and `project_links` / `project_relays`) already applied, without `conversation_groups.pinned_at`.
 * Apply migration 107 (`MIGRATIONS[106]`), ensure `project_links_pair` exists, and advance to 108.
 */
function repairEarlyCrossProjectNumbering(db: Database, version: number): number {
  if (version !== 107) return version;
  const has = (sql: string) => Boolean(db.prepare(sql).get());
  const early =
    has("SELECT 1 FROM pragma_table_info('project_ledger') WHERE name = 'shared'") &&
    !has("SELECT 1 FROM pragma_table_info('conversation_groups') WHERE name = 'pinned_at'");
  if (!early) return version;
  transaction(db, () => {
    db.exec(MIGRATIONS[106]!);
    db.exec(
      'CREATE UNIQUE INDEX IF NOT EXISTS project_links_pair ON project_links(MIN(from_group_id, to_group_id), MAX(from_group_id, to_group_id));',
    );
    db.exec('PRAGMA user_version = 108');
  });
  return 108;
}

/**
 * On the `labs-proactive` branch before `main`'s migrations 105–114 were merged in, the proactive
 * tables migration had number 105 (before 105–114), 111 (before 111–114), or 112 (before 112–114).
 * A data folder migrated by those earlier builds is at `user_version = 105`, `111`, or `112` with
 * `proactive_items` already present, without `conversation_groups.task_extra_roots` (105),
 * `conversations.tech_depth` (111), or `action_guard_rules` (112). Apply the missing migration
 * (`MIGRATIONS[104]`, `MIGRATIONS[110]`, or `MIGRATIONS[111]`) so subsequent migrations (where 115
 * is idempotent) run cleanly without skipping them.
 */
function repairEarlyProactiveNumbering(db: Database, version: number): number {
  if (version !== 105 && version !== 111 && version !== 112) return version;
  const has = (sql: string) => Boolean(db.prepare(sql).get());
  if (!has("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'proactive_items'")) return version;
  if (version === 105) {
    if (has("SELECT 1 FROM pragma_table_info('conversation_groups') WHERE name = 'task_extra_roots'")) return version;
    transaction(db, () => {
      db.exec(MIGRATIONS[104]!);
    });
    return 105;
  }
  if (version === 111) {
    if (has("SELECT 1 FROM pragma_table_info('conversations') WHERE name = 'tech_depth'")) return version;
    transaction(db, () => {
      db.exec(MIGRATIONS[110]!);
    });
    return 111;
  }
  if (has("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'action_guard_rules'")) return version;
  transaction(db, () => {
    db.exec(MIGRATIONS[111]!);
  });
  return 112;
}

/**
 * On earlier builds of `feat/external-bot-mcp` before `main`'s migrations 104–115 were merged in,
 * the External Bots migration had number 104, 105, 111, 112, or 115. A data folder migrated by any
 * of those builds already has `external_bot_clients` and `bot_source` at `user_version` 104..115
 * without the later `main` migrations (`workspace_ask_messages.resumes` at 104,
 * `conversation_groups.task_extra_roots` at 105..110, `conversations.tech_depth` at 111,
 * `action_guard_rules` at 112..114, or `proactive_items` at 115). Apply the missing migrations and
 * advance `user_version` to 116 so migration 116 is not replayed.
 */
function repairEarlyExternalBotsNumbering(db: Database, version: number): number {
  if (version < 104 || version > 115) return version;
  const has = (sql: string) => Boolean(db.prepare(sql).get());
  const hasExternalBots = has("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'external_bot_clients'");
  if (!hasExternalBots) return version;
  const missing104 = !has("SELECT 1 FROM pragma_table_info('workspace_ask_messages') WHERE name = 'resumes'");
  const missing105 = !has("SELECT 1 FROM pragma_table_info('conversation_groups') WHERE name = 'task_extra_roots'");
  const missing111 = !has("SELECT 1 FROM pragma_table_info('conversations') WHERE name = 'tech_depth'");
  const missing112 = !has("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'action_guard_rules'");
  const missing115 = !has("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'proactive_items'");
  if (!missing104 && !missing105 && !missing111 && !missing112 && !missing115) return version;
  const startIndex = missing104 ? 103 : missing105 ? 104 : missing111 ? 110 : missing112 ? 111 : 114;
  transaction(db, () => {
    for (let i = startIndex; i <= 114; i++) db.exec(MIGRATIONS[i]!);
    db.exec('PRAGMA user_version = 116');
  });
  return 116;
}

function migrate(db: Database): void {
  const initial = Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
  const current = repairEarlyExternalBotsNumbering(
    db,
    repairEarlyProactiveNumbering(
      db,
      repairEarlyCrossProjectNumbering(
        db,
        repairEarlyHarnessImprovementsNumbering(
          db,
          repairMissingCustomAcpTable(db, repairEarlyMeetingsNumbering(db, repairEarlyNumbering(db, initial))),
        ),
      ),
    ),
  );
  for (let v = current; v < MIGRATIONS.length; v++) {
    transaction(db, () => {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
  // Unreleased schema-79 databases created before side follow-up attachments were added lack `attachments_json`.
  const hasSideTable = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'side_follow_up_messages'").get());
  if (hasSideTable && !db.prepare("SELECT 1 FROM pragma_table_info('side_follow_up_messages') WHERE name = 'attachments_json'").get()) {
    db.exec('ALTER TABLE side_follow_up_messages ADD COLUMN attachments_json TEXT');
  }
  // Unreleased schema-104/105 databases created on feat/external-bot-mcp before bot-owned projects were added lack `conversation_groups.bot_source`.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('conversation_groups') WHERE name = 'bot_source'").get()) {
    db.exec('ALTER TABLE conversation_groups ADD COLUMN bot_source TEXT');
  }
}

/** A plain connection to another program's SQLite database (no migrations, no pragmas of ours). */
export function openSqliteFile(file: string): Database {
  return new DatabaseSync(file);
}

/**
 * A connection to an open agent's own SQLite database in its state folder, which the run's commands
 * may have written, for the server to take out of it what would widen a later run. Every trigger and
 * view in it is dropped first: a command could otherwise plant a trigger that writes back what the
 * server takes out, on the server's own write or on the CLI's next one (`AFTER UPDATE ON session BEGIN
 * UPDATE session SET permission = … END`), or put a view with `INSTEAD OF` triggers where a table was.
 * Neither OpenCode nor Goose makes any (checked with OpenCode 1.19.5 and Goose 1.58.1). A column a
 * command redefined (generated, or with a check) can still refuse or ignore a write, so the caller
 * reads back what it changed.
 */
export function openRunDatabase(file: string): Database {
  // A hot journal is played back on opening, and can name another file SQLite then opens.
  if (!plainDatabaseFiles(file, true))
    throw new Error(`${file}: not a plain file (a link, a named pipe…), or a journal beside it is not, is left over or is too large`);
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout = 3000; PRAGMA trusted_schema = OFF;');
    const planted = db.prepare("SELECT type, name FROM sqlite_master WHERE type IN ('trigger', 'view')").all() as {
      type: string;
      name: string;
    }[];
    for (const { type, name } of planted) db.exec(`DROP ${type === 'view' ? 'VIEW' : 'TRIGGER'} IF EXISTS "${name.replaceAll('"', '""')}"`);
    // What a command could add for the server's own writes to run as slowly as it likes: a generated
    // column (run on every read of its row) and an index on an expression or with a condition (run on
    // every write) are refused, neither CLI makes one; a check (run on every write) is not run.
    const slow = db
      .prepare(
        `SELECT 1 FROM sqlite_master m, pragma_table_xinfo(m.name) x WHERE m.type = 'table' AND x.hidden IN (2, 3)
         UNION ALL SELECT 1 FROM sqlite_master m, pragma_index_list(m.name) i WHERE m.type = 'table' AND i.partial = 1
         UNION ALL SELECT 1 FROM sqlite_master m, pragma_index_list(m.name) i, pragma_index_xinfo(i.name) c WHERE m.type = 'table' AND c.cid = -2
         LIMIT 1`,
      )
      .get();
    if (slow)
      throw new Error(`${file}: a table has a generated column or an index on an expression or a condition, which neither CLI makes`);
    db.exec('PRAGMA ignore_check_constraints = ON');
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

/** The largest write-ahead log `openRunDatabase` opens a database with: SQLite reads it all on opening. */
const MAX_RUN_WAL_BYTES = 1024 * 1024 * 1024;

/**
 * Whether an open agent's database and the journal files SQLite would open beside it are plain files
 * (or missing, for the journals): a run's commands could have put a link there, or a named pipe, which
 * SQLite's open would wait on forever, holding up the whole server. `forWriting` also refuses a
 * rollback journal with anything in it, which opening the database read-write would play back, and a
 * write-ahead log larger than any the CLIs leave (SQLite reads it all, on the thread that opens it).
 */
export function plainDatabaseFiles(file: string, forWriting = false): boolean {
  try {
    if (!lstatSync(file).isFile()) return false;
  } catch {
    return false;
  }
  for (const journal of ['-wal', '-shm', '-journal']) {
    try {
      const st = lstatSync(file + journal);
      if (!st.isFile()) return false;
      if (forWriting && journal === '-journal' && st.size > 0) return false;
      if (forWriting && journal === '-wal' && st.size > MAX_RUN_WAL_BYTES) return false;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return false;
    }
  }
  return true;
}

/** A query `readRunDatabase` runs, only when the tables it `needs` are there and those it runs `unless` are not. */
export interface RunDatabaseQuery {
  sql: string;
  params?: (string | number | null)[];
  needs?: string[];
  unless?: string[];
}

/** What `readRunDatabase` read: which of the tables are there, and each query's rows (null for one not run). */
export interface RunDatabaseRead {
  present: Set<string>;
  results: (Record<string, unknown>[] | null)[];
}

/**
 * The worker thread that reads one database for `readRunDatabase`: plain files only, read-only, the
 * schema's functions not trusted, one read transaction, each of the tables that is there checked to be
 * a plain table without a generated column. Plain JavaScript, so that it runs as it is wherever the
 * server runs (no file of its own to bundle beside the desktop app's server).
 */
const RUN_DATABASE_WORKER = `
const { parentPort, workerData } = require('node:worker_threads');
const { lstatSync } = require('node:fs');
const emit = process.emitWarning;
process.emitWarning = (w, ...rest) => (String(w).includes('SQLite is an experimental feature') ? undefined : emit.call(process, w, ...rest));
const { DatabaseSync } = require('node:sqlite');
process.emitWarning = emit;
const { file, tables, queries } = workerData;
const plain = (f, optional) => {
  try {
    return lstatSync(f).isFile();
  } catch (err) {
    return optional && err.code === 'ENOENT';
  }
};
let out = { ok: false };
try {
  if (plain(file, false) && ['-wal', '-shm', '-journal'].every((j) => plain(file + j, true))) {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout = 3000; PRAGMA trusted_schema = OFF; BEGIN');
      const kinds = db.prepare('SELECT name, type FROM sqlite_master WHERE name IN (' + tables.map(() => '?').join(', ') + ')').all(...tables);
      const generated = db.prepare('SELECT 1 FROM pragma_table_xinfo(?) WHERE hidden IN (2, 3) LIMIT 1');
      if (!kinds.some((k) => k.type !== 'table' || generated.get(k.name))) {
        const present = new Set(kinds.map((k) => k.name));
        const runs = (q) => (q.needs || []).every((t) => present.has(t)) && !(q.unless || []).some((t) => present.has(t));
        out = { ok: true, present: [...present], results: queries.map((q) => (runs(q) ? db.prepare(q.sql).all(...(q.params || [])) : null)) };
      }
      try {
        db.exec('COMMIT');
      } catch {}
    } finally {
      db.close();
    }
  }
} catch {
  out = { ok: false };
}
parentPort.postMessage(out);
`;

/** How long `readRunDatabase` waits for its worker. */
export const RUN_DATABASE_TIMEOUT_MS = 10_000;

/**
 * The workers `readRunDatabase` started that have not answered, by database. One it gave up on may
 * never end (blocked in SQLite, or in opening a named pipe): no other is started for that database,
 * and the server's exit does not wait for it (`exitAfterRunDatabaseReads`).
 */
const runDatabaseReads = new Map<string, Worker>();

/**
 * Reads an open agent's own SQLite database in its state folder, which the run's commands may have
 * written (while its CLI may still be writing it), in a worker thread the server only waits for up
 * to `timeoutMs`: nothing put there (a link or a named pipe an open would wait on, a view or a
 * generated column whose query takes forever, a table made too large) can hold up the server. See
 * `RUN_DATABASE_WORKER` for how it reads; the queries should return few rows (sums, or with a limit).
 * Undefined when the read fails, does not end in time (the worker is asked to stop, and may not), or
 * an earlier read of the same database has not ended.
 */
export function readRunDatabase(
  file: string,
  tables: readonly string[],
  queries: RunDatabaseQuery[],
  timeoutMs = RUN_DATABASE_TIMEOUT_MS,
): Promise<RunDatabaseRead | undefined> {
  return new Promise((resolve) => {
    if (runDatabaseReads.has(file)) return resolve(undefined);
    let worker: Worker;
    try {
      worker = new Worker(RUN_DATABASE_WORKER, { eval: true, workerData: { file, tables: [...tables], queries } });
    } catch {
      return resolve(undefined);
    }
    runDatabaseReads.set(file, worker);
    worker.unref();
    let settled = false;
    const done = (read: RunDatabaseRead | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(read);
      void worker.terminate().catch(() => undefined);
    };
    const timer = setTimeout(() => done(undefined), timeoutMs);
    timer.unref();
    // A worker that answered is ending: only one that has not answered holds its database's place.
    const ended = () => {
      if (runDatabaseReads.get(file) === worker) runDatabaseReads.delete(file);
    };
    worker.once('message', (m: { ok?: boolean; present?: string[]; results?: RunDatabaseRead['results'] }) => {
      ended();
      done(m?.ok && Array.isArray(m.present) && Array.isArray(m.results) ? { present: new Set(m.present), results: m.results } : undefined);
    });
    worker.once('error', () => {
      ended();
      done(undefined);
    });
    worker.once('exit', () => {
      ended();
      done(undefined);
    });
  });
}

/** How many of `readRunDatabase`'s workers have not answered. */
export function runDatabaseReadsLeft(): number {
  return runDatabaseReads.size;
}

/**
 * For `uncaughtException`: says what was thrown and ends the process, as Node itself does, but at once
 * (SIGKILL) when one of `readRunDatabase`'s workers is left, which Node would wait for, maybe for ever.
 */
export function exitOnUncaughtException(err: unknown, left: () => number = runDatabaseReadsLeft): void {
  console.error('[server] uncaught exception:', err);
  if (left()) process.kill(process.pid, 'SIGKILL');
  process.exit(1);
}

/**
 * Ends the process. Node waits for every worker thread on its way out, and one of `readRunDatabase`'s
 * workers may never end: when any is left after `graceMs`, the process ends at once (SIGKILL), its
 * database already closed by the caller.
 */
export async function exitAfterRunDatabaseReads(code: number, graceMs = 1000, left: () => number = runDatabaseReadsLeft): Promise<never> {
  for (let waited = 0; left() && waited < graceMs; waited += 50) await new Promise((r) => setTimeout(r, 50));
  if (left()) process.kill(process.pid, 'SIGKILL');
  return process.exit(code);
}

/**
 * The files this process holds SQLite locks on while it runs: its database with its journal files
 * (`openDatabase`), and its data folder's lock (`lockDataDir`); and the files it keeps from the
 * Files panel and downloads for what they hold: the key its secrets are encrypted with (`withholdFile`).
 */
const lockedFiles = new Set<string>();

/** Keeps `file` from the Files panel, downloads and shares (`withheldFileKeys`), as if it were not there. */
export function withholdFile(file: string): void {
  lockedFiles.add(file);
}

/**
 * The files the server never opens itself for the Files panel, a download or a share, as `dev:ino`
 * (`fileKey`). Those it holds SQLite locks on: the system drops every lock a process holds on a file
 * as soon as that process closes any other handle to it (POSIX advisory locks), so reading
 * `server.lock` in the Files panel would free the data folder for a second server, and reading
 * `relay.db` would drop SQLite's own locks while the database is in use. And the secrets' key file
 * (`withholdFile`), which a reply could otherwise link to. By file, not path: a link or another
 * letter case names it too.
 */
export function withheldFileKeys(): Set<string> {
  const keys = new Set<string>();
  for (const file of lockedFiles) {
    try {
      keys.add(fileKey(statSync(file, { bigint: true })));
    } catch {
      /* not there (yet): a journal file */
    }
  }
  return keys;
}

/**
 * A file's identity on this computer, whatever path names it. From a `bigint` stat only: Windows'
 * file ids are 64 bits, which a plain number rounds above 2^53, so that two files made one after the
 * other (a folder and the key file in it) could get the same one.
 */
export function fileKey(st: { dev: bigint; ino: bigint }): string {
  return `${st.dev}:${st.ino}`;
}

/** Open (or create) the database. The file holds API keys, so it is readable by the owner only. */
export function openDatabase(file: string): Database {
  if (file !== ':memory:') {
    mkdirSync(dirname(file), { recursive: true });
    closeSync(openSync(file, 'a', 0o600));
    chmodSync(file, 0o600); // SQLite gives the -wal / -shm files the same mode
    for (const suffix of ['', '-wal', '-shm', '-journal']) lockedFiles.add(`${file}${suffix}`);
  }
  const db = new DatabaseSync(file);
  // secure_delete: overwrite deleted content (removed API keys, deleted chats) instead of leaving it in free pages.
  // synchronous = NORMAL is SQLite's recommended WAL durability mode (crash-safe, avoids per-commit fsync stalls).
  // cache_size = -16000 caps the SQLite page cache at ~16 MiB and journal_size_limit caps WAL retention at 64 MiB.
  db.exec(
    'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA secure_delete = ON; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -16000; PRAGMA journal_size_limit = 67108864;',
  );
  migrate(db);
  return db;
}

/**
 * The data folders this process holds (`lockDataDir`), kept here for as long as it runs: a handle
 * nothing refers to any more would be collected, and its connection, with the lock, closed with it.
 */
const heldDataDirs: Database[] = [];

/** The file a running server holds its data folder with (a SQLite database that stays empty). */
export function dataLockFile(dataDir: string): string {
  return join(dataDir, 'server.lock');
}

/**
 * Takes the data folder for this server while it runs, or returns undefined when another server
 * holds it. Two servers on one data folder would undo each other: at its start each one kills the
 * processes of the other's sandboxed runs and removes their folders, marks the other's streaming
 * replies aborted and expires their approvals, and removes the temporary folders of the other's
 * shares in progress, and both would send every schedule. So a second server on the same data folder
 * (`npm run dev` beside an `npm start` of the same checkout, say) refuses to start.
 *
 * The lock is SQLite's own on that file (an exclusive transaction kept open, with the journal in
 * memory so no other file is made): the system releases it when the process ends, however it ends,
 * so a server that was killed leaves no stale lock, and a process that later gets its pid holds
 * nothing. The folder stays held until the process ends (the handle is kept here, `heldDataDirs`,
 * whether the caller keeps it or not); closing the returned handle releases it sooner.
 */
export function lockDataDir(dataDir: string): Database | undefined {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(dataLockFile(dataDir));
  try {
    db.exec('PRAGMA busy_timeout = 0; PRAGMA journal_mode = MEMORY; BEGIN EXCLUSIVE;');
    heldDataDirs.push(db);
    lockedFiles.add(dataLockFile(dataDir));
    return db;
  } catch (err) {
    db.close();
    if ((err as { errcode?: number }).errcode === 5) return undefined; // SQLITE_BUSY: another server holds it
    throw err;
  }
}

export function transaction<T>(db: Database, fn: () => T): T {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    // On SQLITE_FULL / SQLITE_IOERR SQLite may already have rolled the transaction back automatically;
    // swallowing rollback errors preserves the original write failure.
    try {
      db.exec('ROLLBACK');
    } catch {
      /* already rolled back */
    }
    throw err;
  }
}

/** node:sqlite cannot bind `undefined`. */
export function nul<T>(v: T | undefined): T | null {
  return v === undefined ? null : v;
}
