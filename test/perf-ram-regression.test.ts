import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatMessage, Conversation } from '../src/shared/types';
import { createApp } from '../src/server/app';
import { openDatabase, prepareCached, type Database } from '../src/server/db';
import {
  buildPcm16Wav,
  buildPcm16WavHeader,
  DiarizationService,
  EMBEDDING_MODEL,
  SEGMENTATION_MODEL,
  SHERPA_BUILDS,
  SHERPA_TAG,
} from '../src/server/diarization';
import { Hub } from '../src/server/hub';
import { LlmCostProxy, parseSseUsageLine } from '../src/server/llmCostProxy';
import { NativeSetupService } from '../src/server/native';
import { Orchestrator } from '../src/server/orchestrator';
import { FrameDecoder } from '../src/server/process';
import { ProviderService } from '../src/server/providers';
import { SettingsStore } from '../src/server/settings';
import { Store } from '../src/server/store';
import { BlockPatchStore } from '../src/server/toolOutputCompact';
import { WorkspaceIndexRegistry, WorkspaceMetadataIndex } from '../src/server/workspaceIndex';
import { PageAlerts } from '../src/web/alerts';
import { lastPlace, placeFiles } from '../src/web/filePlaces';
import { createReplySelectionHub } from '../src/web/replySelection';
import { markStop, stopMark } from '../src/web/stopMarks';

function sampleConv(id: string, title = `Conv ${id}`, extra: Partial<Conversation> = {}): Conversation {
  const now = Date.now();
  return {
    id,
    title,
    createdAt: now,
    updatedAt: now,
    agents: [{ id: 'a1', name: 'Claude', provider: 'claude', role: 'Helper' }],
    settings: { mode: 'relay', rounds: 1, maxHops: 2, permission: 'read-only', cwd: tmpdir() },
    messages: [],
    agentState: {},
    worktrees: {},
    ...extra,
  };
}

function agentMsg(id: string, text: string, extra: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id,
    author: { kind: 'agent', agentId: 'a1' },
    agentName: 'Claude',
    provider: 'claude',
    createdAt: Date.now(),
    status: 'done',
    parts: [{ type: 'text', text }],
    ...extra,
  };
}

describe('performance and RAM regression suite', () => {
  let dir: string;
  let db: Database;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'relay-perf-'));
    db = openDatabase(join(dir, 'relay.db'));
  });

  afterEach(() => {
    try {
      db.close();
    } catch {
      /* already closed */
    }
    rmSync(dir, { recursive: true, force: true });
  });

  describe('SQLite pragmas, hot indexes, and prepared statement caching', () => {
    it('configures WAL memory/durability pragmas while preserving secure_delete and foreign_keys', () => {
      const pragma = (name: string) => {
        const row = db.prepare(`PRAGMA ${name}`).get() as Record<string, unknown>;
        return Object.values(row)[0];
      };
      expect(String(pragma('journal_mode')).toLowerCase()).toBe('wal');
      expect(Number(pragma('synchronous'))).toBe(1); // NORMAL
      expect(Number(pragma('foreign_keys'))).toBe(1);
      expect(Number(pragma('secure_delete'))).toBe(1);
      expect(Number(pragma('temp_store'))).toBe(2); // MEMORY
      expect(Number(pragma('cache_size'))).toBe(-16000);
      expect(Number(pragma('journal_size_limit'))).toBe(67108864);
    });

    it('creates all schema-92 hot indexes and uses them in query plans', () => {
      const names = new Set(
        (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as { name: string }[]).map((r) => r.name),
      );
      for (const expected of [
        'conversations_by_group',
        'conversations_by_updated',
        'messages_conv_author_seq',
        'messages_with_plan',
        'notifications_unread',
        'schedules_by_made',
        'schedules_by_last_chat',
        'task_cards_by_conversation',
        'cli_sessions_by_created',
        'outbox_by_status',
      ]) {
        expect(names.has(expected), `missing index ${expected}`).toBe(true);
      }
      const planGroup = (db.prepare('EXPLAIN QUERY PLAN SELECT id FROM conversations WHERE group_id = ?').all('g1') as { detail: string }[])
        .map((r) => r.detail)
        .join(' ');
      expect(planGroup).toContain('conversations_by_group');

      const planMsg = (
        db.prepare("EXPLAIN QUERY PLAN SELECT MAX(seq) FROM messages WHERE conversation_id = ? AND author_kind = 'agent'").all('c1') as {
          detail: string;
        }[]
      )
        .map((r) => r.detail)
        .join(' ');
      expect(planMsg).toContain('messages_conv_author_seq');
    });

    it('reuses compiled statements per Database handle via prepareCached()', () => {
      const sql = 'SELECT id FROM conversations WHERE id = ?';
      const s1 = prepareCached(db, sql);
      const s2 = prepareCached(db, sql);
      expect(s1).toBe(s2);

      const otherDb = openDatabase(':memory:');
      try {
        expect(prepareCached(otherDb, sql)).not.toBe(s1);
      } finally {
        otherDb.close();
      }
    });
  });

  describe('Store bounded LRU cache, zero-hydration queries, streaming upsert, search, and usage', () => {
    it('evicts idle conversations past cache limit while preserving pinned and dirty conversations', () => {
      const store = new Store(db);
      store.setCacheLimit(4);
      const pinned = new Set<string>(['c-1']);
      store.setPinCheck((id) => pinned.has(id));

      for (let i = 1; i <= 8; i++) {
        store.create(sampleConv(`c-${i}`));
      }
      // Freshly loaded store starts with empty cache; load all 8 and confirm LRU eviction bounds resident count.
      const fresh = new Store(db);
      fresh.setCacheLimit(4);
      fresh.setPinCheck((id) => pinned.has(id));
      for (let i = 1; i <= 8; i++) {
        expect(fresh.get(`c-${i}`)).toBeDefined();
      }
      expect(fresh.cachedCount()).toBeLessThanOrEqual(4);
      // Pinned conversation c-1 stayed resident even though it was accessed first.
      const pinnedRef = fresh.get('c-1');
      for (let i = 2; i <= 8; i++) fresh.get(`c-${i}`);
      expect(fresh.get('c-1')).toBe(pinnedRef);

      // Dirty conversation is also never evicted until flushed.
      const dirtyConv = fresh.get('c-2')!;
      const msg = agentMsg('m-dirty', 'still streaming', { status: 'streaming' });
      dirtyConv.messages.push(msg);
      fresh.saveMessage('c-2', msg, false);
      for (let i = 3; i <= 8; i++) fresh.get(`c-${i}`);
      expect(fresh.get('c-2')).toBe(dirtyConv);
      fresh.flush('c-2');
    });

    it('exists(), permissionOf(), and projectTaskProgress() / listGroups() do not hydrate uncached chats into Store.cache', async () => {
      const store = new Store(db);
      store.createGroup({ id: 'g-perf', name: 'Proj' });
      store.setTaskGroup('g-perf', true, 'Ship optimization');
      for (let i = 1; i <= 5; i++) {
        const conv = sampleConv(`p-${i}`, `Task ${i}`);
        conv.settings.permission = i % 2 === 0 ? 'edit' : 'read-only';
        store.create(conv);
        store.moveToGroup(conv.id, 'g-perf');
        const msg = agentMsg(`pm-${i}`, `Completed task ${i}`);
        conv.messages.push(msg);
        store.saveMessage(conv.id, msg, true);
      }

      // Open a fresh Store + Orchestrator (empty cache) and inspect via lightweight APIs + listGroups().
      const freshStore = new Store(db);
      const settings = new SettingsStore(db);
      const hub = new Hub();
      const orch = new Orchestrator(freshStore, hub, settings);
      try {
        expect(freshStore.cachedCount()).toBe(0);
        expect(freshStore.exists('p-1')).toBe(true);
        expect(freshStore.exists('missing-id')).toBe(false);
        expect(freshStore.permissionOf('p-2')).toBe('edit');
        expect(freshStore.permissionOf('p-1')).toBe('read-only');
        expect(freshStore.cachedCount()).toBe(0);

        const groups = orch.listGroups();
        const proj = groups.find((g) => g.id === 'g-perf');
        expect(proj?.task?.progress).toEqual({ done: 5, total: 5 });
        expect(freshStore.cachedCount()).toBe(0);

        const board = orch.taskBoard('g-perf');
        expect(board?.threads).toHaveLength(5);
        expect(board?.threads.every((th) => th.finished)).toBe(true);
        expect(freshStore.cachedCount()).toBe(0);
      } finally {
        orch.stopAll();
        await orch.settled(4000);
      }
    });

    it('skips rewriting unchanged finalized message_parts during streaming flushes and preserves exact reload fidelity', () => {
      const store = new Store(db);
      const conv = sampleConv('stream-conv');
      store.create(conv);
      const msg = agentMsg('m-stream', '', {
        status: 'streaming',
        parts: [
          ...Array.from({ length: 15 }, (_, i) => ({
            type: 'tool' as const,
            id: `t-${i}`,
            name: 'read_file',
            detail: `file-${i}.ts`,
            status: 'done' as const,
            output: `output-${i}`,
          })),
          { type: 'text' as const, text: 'hello' },
        ],
      });
      conv.messages.push(msg);
      store.saveMessage(conv.id, msg, true);

      const totalChanges = () => Number((db.prepare('SELECT total_changes() AS n').get() as { n: number }).n);
      const before = totalChanges();

      // Append text to only the final streaming part and flush.
      (msg.parts[15] as { type: 'text'; text: string }).text += ' world';
      store.saveMessage(conv.id, msg, true);
      const deltaChanges = totalChanges() - before;
      // Only 1 message upsert + 1 changed part upsert (NOT 16 deletes + 16 inserts = 32+ changes).
      expect(deltaChanges).toBeLessThanOrEqual(4);

      // Shrink parts and finalize, then verify reload matches byte-for-byte.
      msg.parts = msg.parts.slice(0, 3);
      msg.status = 'done';
      store.saveMessage(conv.id, msg, true);
      const reloaded = new Store(db).get(conv.id)!;
      expect(reloaded.messages[0]!.parts).toEqual(msg.parts);
    });

    it('streams Store.search() rows without dropping multi-term matches, tie-breaking, or review matches', () => {
      const store = new Store(db);
      const c1 = sampleConv('s-1', 'Alpha notes');
      store.create(c1);
      const m1 = agentMsg('sm-1', 'first mention of quantum');
      const m2 = agentMsg('sm-2', 'quantum mechanics and entanglement explained');
      c1.messages.push(m1, m2);
      store.saveMessage(c1.id, m1, true);
      store.saveMessage(c1.id, m2, true);

      const c2 = sampleConv('s-2', 'Quantum Entanglement Title');
      store.create(c2);

      const hits = store.search('QUANTUM entanglement');
      expect(hits.map((h) => h.id)).toEqual(['s-2', 's-1']);
      expect(hits[1]!.matches).toBe(2);
      expect(hits[1]!.snippet?.toLowerCase()).toContain('entanglement');
    });

    it('computes conversationUsage() without flushing unrelated dirty conversations', () => {
      const store = new Store(db);
      const c1 = sampleConv('u-1');
      const c2 = sampleConv('u-2');
      store.create(c1);
      store.create(c2);

      const m1 = agentMsg('um-1', 'done', { meta: { costUsd: 0.25, inputTokens: 100, outputTokens: 50 } });
      c1.messages.push(m1);
      store.saveMessage(c1.id, m1, true);

      // Leave c2 dirty with an unflushed streaming message.
      const m2 = agentMsg('um-2', 'streaming', { status: 'streaming' });
      c2.messages.push(m2);
      store.saveMessage(c2.id, m2, false);

      const usage = store.conversationUsage(c1.id);
      expect(usage.costUsd).toBe(0.25);
      expect(usage.totalTokens).toBe(150);

      // Unrelated c2 should still not have been forced to disk by c1's usage query.
      const rowsC2 = db.prepare('SELECT id FROM messages WHERE conversation_id = ?').all(c2.id);
      expect(rowsC2).toHaveLength(0);
      store.flush(c2.id);
    });

    it('matches cached and uncached threadRuntimeSummaries() across edge cases and uses messages_with_plan index', () => {
      const store = new Store(db);
      // 1. Non-ready plan containing `"awaitingConfirmation":true` in text must NOT count as pendingPlan.
      const cFakePlan = sampleConv('rt-fake-plan');
      store.create(cFakePlan);
      const fakePlanMsg = agentMsg('m-fake-plan', 'text', {
        plan: {
          status: 'failed',
          summary: 'saw "awaitingConfirmation":true in logs',
          agents: [],
          mode: 'relay',
          rounds: 1,
          maxHops: 2,
          awaitingConfirmation: true,
        } as unknown as ChatMessage['plan'],
      });
      cFakePlan.messages.push(fakePlanMsg);
      store.saveMessage(cFakePlan.id, fakePlanMsg, true);

      // 2. Ready awaitingConfirmation plan MUST count as pendingPlan.
      const cRealPlan = sampleConv('rt-real-plan');
      store.create(cRealPlan);
      const realPlanMsg = agentMsg('m-real-plan', 'text', {
        plan: {
          status: 'ready',
          summary: 'team ready',
          agents: [],
          mode: 'relay',
          rounds: 1,
          maxHops: 2,
          awaitingConfirmation: true,
        } as unknown as ChatMessage['plan'],
      });
      cRealPlan.messages.push(realPlanMsg);
      store.saveMessage(cRealPlan.id, realPlanMsg, true);

      // 3. Streaming reply with blocked progress part is NOT blocked (`replyBlocksGoal` ignores streaming).
      const cStreamBlocked = sampleConv('rt-stream-blocked');
      store.create(cStreamBlocked);
      const sbMsg = agentMsg('m-sb', '', {
        status: 'streaming',
        parts: [{ type: 'progress', status: 'blocked', text: 'waiting' }],
      });
      cStreamBlocked.messages.push(sbMsg);
      store.saveMessage(cStreamBlocked.id, sbMsg, true);

      // 4. Finished reply with blocked progress part IS blocked.
      const cDoneBlocked = sampleConv('rt-done-blocked');
      store.create(cDoneBlocked);
      const dbMsg = agentMsg('m-db', '', {
        status: 'done',
        parts: [{ type: 'progress', status: 'blocked', text: 'needs input' }],
      });
      cDoneBlocked.messages.push(dbMsg);
      store.saveMessage(cDoneBlocked.id, dbMsg, true);

      // 5. Crash-recovered queue whose only entry already exists in `messages` is NOT queued.
      const cRecoveredQ = sampleConv('rt-recovered-q');
      store.create(cRecoveredQ);
      const savedQMsg: ChatMessage = {
        id: 'q-already-saved',
        author: { kind: 'user' },
        createdAt: Date.now(),
        status: 'done',
        parts: [{ type: 'text', text: 'already persisted' }],
      };
      cRecoveredQ.messages.push(savedQMsg);
      store.saveMessage(cRecoveredQ.id, savedQMsg, true);
      db.prepare('UPDATE conversations SET queue = ? WHERE id = ?').run(
        JSON.stringify([{ id: 'q-already-saved', text: 'already persisted', createdAt: Date.now() }]),
        cRecoveredQ.id,
      );

      // Verify SQLite uses the partial `messages_with_plan` index for the pendingPlan query.
      const planDetail = (
        db
          .prepare(
            `EXPLAIN QUERY PLAN SELECT 1 FROM messages
             WHERE conversation_id = ? AND plan IS NOT NULL
               AND json_valid(plan) AND json_extract(plan, '$.status') = 'ready'
               AND json_extract(plan, '$.awaitingConfirmation') = 1 LIMIT 1`,
          )
          .all('rt-real-plan') as { detail: string }[]
      )
        .map((r) => r.detail)
        .join(' ');
      expect(planDetail).toContain('messages_with_plan');

      // Compare fresh uncached summaries vs hydrated cached summaries: must match 100%.
      // Restore `m-sb` to `'streaming'` after `new Store(db)` (Store's constructor marks crashed streaming rows aborted).
      const ids = [cFakePlan.id, cRealPlan.id, cStreamBlocked.id, cDoneBlocked.id, cRecoveredQ.id];
      const uncachedStore = new Store(db);
      db.prepare("UPDATE messages SET status = 'streaming', interrupted = NULL WHERE id = ?").run('m-sb');
      const uncached = uncachedStore.threadRuntimeSummaries(ids);
      expect(uncachedStore.cachedCount()).toBe(0);
      for (const id of ids) uncachedStore.get(id);
      const cached = uncachedStore.threadRuntimeSummaries(ids);
      for (const id of ids) {
        expect(uncached.get(id)).toEqual(cached.get(id));
      }
      expect(uncached.get(cFakePlan.id)!.pendingPlan).toBe(false);
      expect(uncached.get(cRealPlan.id)!.pendingPlan).toBe(true);
      expect(uncached.get(cStreamBlocked.id)!.lastReplyBlocked).toBe(false);
      expect(uncached.get(cDoneBlocked.id)!.lastReplyBlocked).toBe(true);
      expect(uncached.get(cRecoveredQ.id)!.queued).toBe(false);
    });

    it('does not poison savedStreamingParts if a flush transaction rolls back', () => {
      const store = new Store(db);
      const conv = sampleConv('rb-conv');
      store.create(conv);
      const msg = agentMsg('m-rb', 'v1', { status: 'streaming' });
      conv.messages.push(msg);
      store.saveMessage(conv.id, msg, true);

      // Install a trigger that aborts the next message_parts update, causing rollback.
      db.exec(`CREATE TRIGGER fail_part_update BEFORE UPDATE ON message_parts BEGIN SELECT RAISE(ABORT, 'disk full'); END;`);
      (msg.parts[0] as { type: 'text'; text: string }).text = 'v2-rolled-back';
      expect(() => store.saveMessage(conv.id, msg, true)).toThrow(/disk full/);

      // Remove trigger and flush again without further text changes: v2 must actually persist!
      db.exec('DROP TRIGGER fail_part_update;');
      store.flush(conv.id);
      const reloaded = new Store(db).get(conv.id)!;
      expect((reloaded.messages[0]!.parts[0] as { type: 'text'; text: string }).text).toBe('v2-rolled-back');
    });

    it('bounds Store.cache on Store.create() and deduplicates in-chat scheduled usage alongside side follow-ups', () => {
      const store = new Store(db);
      store.setCacheLimit(3);
      for (let i = 0; i < 6; i++) store.create(sampleConv(`cr-${i}`));
      expect(store.cachedCount()).toBeLessThanOrEqual(3);

      // In-chat scheduled message matching both conversation_id and schedule_id must be counted once,
      // while a side follow-up message in the same conversation is also included.
      const c = store.get('cr-5')!;
      db.prepare(
        `INSERT INTO schedules (conversation_id, text, repeat, time_zone, lang, enabled, approvals, missed, updated_at, new_chat, made_id)
         VALUES (?, 'run', '{"kind":"interval","everyMinutes":60}', 'UTC', 'en', 1, 'ask', 'skip', 1, 0, 'sched-1')`,
      ).run(c.id);
      const schedMsg = agentMsg('m-sched-both', 'done', {
        scheduleId: 'sched-1',
        meta: { costUsd: 0.4, inputTokens: 200, outputTokens: 100 },
      });
      c.messages.push(schedMsg);
      store.saveMessage(c.id, schedMsg, true);
      db.prepare(
        `INSERT INTO side_follow_up_threads (id, conversation_id, message_id, kind, agent_id, agent_name, provider, created_at, updated_at)
         VALUES ('st-1', ?, ?, 'message', 'a1', 'Claude', 'claude', 1, 1)`,
      ).run(c.id, schedMsg.id);
      db.prepare(
        `INSERT INTO side_follow_up_messages (id, thread_id, conversation_id, seq, role, text, status, created_at, cost_usd, input_tokens, output_tokens)
         VALUES ('sm-1', 'st-1', ?, 0, 'agent', 'side', 'done', 1, 0.1, 50, 25)`,
      ).run(c.id);

      const usage = store.conversationUsage(c.id);
      expect(usage.costUsd).toBe(0.5);
      expect(usage.totalTokens).toBe(375);
    });
  });

  describe('DiarizationService streaming WAV assembly', () => {
    it('streams WAV header + PCM to disk in diarizeFull() matching buildPcm16Wav() byte-for-byte', async () => {
      const settings = new SettingsStore(db);
      settings.setVoice({ diarization: true });
      const dDir = join(dir, 'diarize');
      const build = SHERPA_BUILDS['darwin-arm64']!;
      const binPath = join(dDir, 'engine', SHERPA_TAG, build.bin);
      mkdirSync(join(dDir, 'models'), { recursive: true });
      mkdirSync(dirname(binPath), { recursive: true });
      writeFileSync(binPath, '#!/bin/sh\n');
      writeFileSync(join(dDir, 'models', SEGMENTATION_MODEL.file), 'seg');
      writeFileSync(join(dDir, 'models', EMBEDDING_MODEL.file), 'emb');

      let capturedWav: Buffer | undefined;
      const service = new DiarizationService(settings, {
        platform: 'darwin',
        arch: 'arm64',
        dir: dDir,
        run: async (opts) => {
          const wavArg = opts.args[opts.args.length - 1]!;
          if (wavArg.includes('full-')) capturedWav = readFileSync(wavArg);
          return {
            code: 0,
            signal: null,
            stdout: '0.00 -- 1.00 speaker_00\n',
            stdoutBytes: Buffer.from('0.00 -- 1.00 speaker_00\n'),
            stdoutTruncated: false,
            stdoutSize: 24,
            stderr: '',
            timedOut: false,
            aborted: false,
          };
        },
      });
      const pcmChunk1 = Buffer.alloc(3200, 0x11);
      const pcmChunk2 = Buffer.alloc(3200, 0x22);
      const wav1 = buildPcm16Wav(pcmChunk1, 16000, 1);
      const wav2 = buildPcm16Wav(pcmChunk2, 16000, 1);
      expect(buildPcm16WavHeader(pcmChunk1.length, 16000, 1).length).toBe(44);
      await service.diarizeChunk('meet-1', wav1, { startMs: 0, endMs: 100 });
      await service.diarizeChunk('meet-1', wav2, { startMs: 100, endMs: 200 });
      await service.diarizeFull('meet-1');

      expect(capturedWav).toBeDefined();
      // Streamed WAV has exact 44-byte header + full accumulated PCM payload (matching buildPcm16Wav()).
      const pcmBody = capturedWav!.subarray(44);
      expect(pcmBody.length).toBeGreaterThanOrEqual(pcmChunk1.length + pcmChunk2.length);
      expect(capturedWav!.equals(buildPcm16Wav(pcmBody, 16000, 1))).toBe(true);
    });
  });

  describe('BlockPatchStore & LlmCostProxy memory bounds', () => {
    it('omits duplicate text inside PatchEntry when unchanged while returning originalText on cache hit', () => {
      const store = new BlockPatchStore({ level: 'medium', minChars: 500 });
      const bigError = 'Error: build failed\n' + 'x'.repeat(2000);
      const first = store.compactBlock('call-1', bigError, { isError: true });
      const second = store.compactBlock('call-1', bigError, { isError: true });
      expect(first.changed).toBe(false);
      expect(first.text).toBe(bigError);
      expect(second.cached).toBe(true);
      expect(second.text).toBe(bigError);
      // Verify internal PatchEntry does not retain a duplicate copy of `bigError`.
      const entries = [...(store as unknown as { patches: Map<string, { text?: string }> }).patches.values()];
      expect(entries).toHaveLength(1);
      expect(entries[0]!.text).toBeUndefined();
    });

    it('extracts usage incrementally from > 5 MiB SSE responses without hitting the old 4 MiB buffer cap', async () => {
      const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 };
      parseSseUsageLine('data: {"type":"message_start","message":{"usage":{"input_tokens":1200,"cache_read_input_tokens":900}}}', usage);
      parseSseUsageLine('data: {"type":"message_delta","usage":{"output_tokens":345}}', usage);
      expect(usage).toEqual({ inputTokens: 1200, outputTokens: 345, cacheReadTokens: 900, cacheCreationTokens: 0 });

      // End-to-end streaming test through LlmCostProxy exceeding the old 4 MiB cap (5.2 MiB of deltas before final usage).
      const upstream = createServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('data: {"type":"message_start","message":{"usage":{"input_tokens":400,"cache_read_input_tokens":200}}}\n\n');
        const filler = `data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"${'a'.repeat(32 * 1024)}"}}\n\n`;
        for (let i = 0; i < 170; i++) res.write(filler); // > 5.4 MiB streamed
        res.write('data: {"type":"message_delta","usage":{"output_tokens":777}}\n\n');
        res.end();
      });
      await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
      const upstreamPort = (upstream.address() as { port: number }).port;
      const proxy = new LlmCostProxy();
      await proxy.start();
      try {
        const route = proxy.createRoute(`http://127.0.0.1:${upstreamPort}`, { level: 'medium' });
        const resp = await fetch(`${route.baseUrl}/v1/messages`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: 'claude', messages: [{ role: 'user', content: 'hi' }] }),
        });
        // Drain response body
        await resp.text();
        const stats = route.metrics();
        expect(stats.inputTokens).toBe(400);
        expect(stats.cacheReadTokens).toBe(200);
        expect(stats.outputTokens).toBe(777);
        route.close();
      } finally {
        await proxy.stop();
        await new Promise<void>((resolve) => upstream.close(() => resolve()));
      }
    });

    it('preserves usage on > 400 KB single-line OpenAI response.completed SSE events and split UTF-8 chunks', async () => {
      const bigOutput = '你好🚀'.repeat(60_000); // > 400 KB single-line JSON payload
      const lineBuf = Buffer.from(
        `data: {"type":"response.completed","response":{"output":[{"text":"${bigOutput}"}],"usage":{"input_tokens":1111,"output_tokens":2222,"input_tokens_details":{"cached_tokens":333}}}}\n\n`,
        'utf8',
      );
      const upstream = createServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        // Intentionally split at odd byte offsets so multi-byte UTF-8 characters cross chunk boundaries.
        for (let off = 0; off < lineBuf.length; off += 777) {
          res.write(lineBuf.subarray(off, Math.min(lineBuf.length, off + 777)));
        }
        res.end();
      });
      await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
      const upstreamPort = (upstream.address() as { port: number }).port;
      const proxy = new LlmCostProxy();
      await proxy.start();
      try {
        const route = proxy.createRoute(`http://127.0.0.1:${upstreamPort}`, { level: 'medium' });
        const resp = await fetch(`${route.baseUrl}/v1/responses`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: 'gpt-5', input: 'hi' }),
        });
        await resp.text();
        const stats = route.metrics();
        expect(stats.inputTokens).toBe(1111);
        expect(stats.outputTokens).toBe(2222);
        expect(stats.cacheReadTokens).toBe(333);
        route.close();
      } finally {
        await proxy.stop();
        await new Promise<void>((resolve) => upstream.close(() => resolve()));
      }
    });
  });

  describe('WorkspaceIndexRegistry idle TTL, binary prefix probe, NativeSetupService LRU, and FrameDecoder', () => {
    it('evicts idle :memory: workspace indexes via idleTtlMs and skips binary files cleanly', () => {
      const ws1 = mkdtempSync(join(dir, 'ws1-'));
      const ws2 = mkdtempSync(join(dir, 'ws2-'));
      writeFileSync(join(ws1, 'hello.ts'), 'export function greet() { return 1; }\n');
      // 16 KB binary file with NUL byte in first 4 KB.
      const bin = Buffer.alloc(16 * 1024, 0x41);
      bin[100] = 0;
      writeFileSync(join(ws1, 'blob.dat'), bin);

      let now = 1_000_000;
      const registry = new WorkspaceIndexRegistry(8, { idleTtlMs: 60_000, now: () => now });
      try {
        const idx1 = registry.forRoot(ws1);
        const res = idx1.query('SELECT path FROM files ORDER BY path');
        expect(res.rows.map((r) => r.path)).toEqual(['hello.ts']);
        registry.forRoot(ws2);
        expect(registry.size()).toBe(2);

        now += 61_000;
        expect(registry.sweepIdle()).toBe(2);
        expect(registry.size()).toBe(0);
      } finally {
        registry.closeAll();
      }
    });

    it('bounds WorkspaceMetadataIndex protected path exclusions with pre-normalized roots', () => {
      const ws = mkdtempSync(join(dir, 'ws-prot-'));
      const secretDir = mkdtempSync(join(ws, 'secret-'));
      writeFileSync(join(ws, 'ok.ts'), 'export const ok = true;\n');
      writeFileSync(join(secretDir, 'hidden.ts'), 'export const hidden = true;\n');
      const idx = new WorkspaceMetadataIndex(ws, { protectedPaths: () => [secretDir] });
      try {
        const res = idx.query('SELECT path FROM files ORDER BY path');
        expect(res.rows.map((r) => r.path)).toEqual(['ok.ts']);
      } finally {
        idx.close();
      }
    });

    it('caps NativeSetupService caches at 128 entries across ephemeral worktrees', async () => {
      const native = new NativeSetupService({
        bin: () => '/nonexistent',
        env: () => ({}),
      });
      // Non-builtin provider resolves immediately without spawning a CLI; exercise LRU cap via custom provider?
      // Non-builtin returns early before caching; test LRU cap with builtin provider and nonexistent bin (fails fast).
      for (let i = 0; i < 150; i++) {
        await native.get('claude', join(dir, `wt-${i}`));
      }
      const cacheSize = (native as unknown as { cache: Map<string, unknown> }).cache.size;
      const answeredSize = (native as unknown as { answered: Map<string, unknown> }).answered.size;
      expect(cacheSize).toBeLessThanOrEqual(128);
      expect(answeredSize).toBeLessThanOrEqual(128);
    });

    it('decodes multi-chunk large LSP frames accurately in FrameDecoder without O(N^2) corruption', () => {
      const decoder = new FrameDecoder();
      const payload = JSON.stringify({ jsonrpc: '2.0', id: 1, text: 'hello-🚀-'.repeat(4000) });
      const body = Buffer.from(payload, 'utf8');
      const full = Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'), body]);

      const received: Record<string, unknown>[] = [];
      for (let off = 0; off < full.length; off += 137) {
        received.push(...decoder.push(full.subarray(off, Math.min(full.length, off + 137))));
      }
      expect(received).toHaveLength(1);
      expect(received[0]!.id).toBe(1);
      expect((received[0]!.text as string).length).toBe('hello-🚀-'.length * 4000);
    });
  });

  describe('HTTP attachment streaming and zero-copy responses', () => {
    it('serves both small (<= 256 KB) and large (> 256 KB streamed) conversation attachments with identical bytes', async () => {
      const store = new Store(db);
      const settings = new SettingsStore(db);
      const hub = new Hub();
      const orchestrator = new Orchestrator(store, hub, settings);
      const app = createApp({ auth: null, store, settings, hub, orchestrator, providers: new ProviderService(settings) });
      try {
        const conv = sampleConv('att-conv');
        store.create(conv);

        const largePayload = Buffer.alloc(320 * 1024, 0x5a);
        const smallPayload = Buffer.from('small-attachment-body');

        // Upload via API isn't needed if we send a message with attachments through store/attachments, or POST /messages.
        const resCreate = await app.request(`/api/conversations/${conv.id}/messages`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', host: '127.0.0.1:8789', origin: 'http://127.0.0.1:8789' },
          body: JSON.stringify({
            text: 'attached',
            attachments: [
              { name: 'small.txt', mimeType: 'text/plain', data: smallPayload.toString('base64') },
              { name: 'large.bin', mimeType: 'application/octet-stream', data: largePayload.toString('base64') },
            ],
          }),
        });
        // Starting a run without CLIs may still save the user message (202 or 400); check persisted message parts.
        expect([200, 202]).toContain(resCreate.status);
        const updated = store.get(conv.id)!;
        const attParts = updated.messages[0]!.parts.filter((p) => p.type === 'attachment');
        expect(attParts).toHaveLength(2);

        const rSmall = await app.request(`/api/conversations/${conv.id}/attachments/${attParts[0]!.id}`, {
          headers: { host: '127.0.0.1:8789' },
        });
        expect(rSmall.status).toBe(200);
        expect(Buffer.from(await rSmall.arrayBuffer()).equals(smallPayload)).toBe(true);

        const rLarge = await app.request(`/api/conversations/${conv.id}/attachments/${attParts[1]!.id}`, {
          headers: { host: '127.0.0.1:8789' },
        });
        expect(rLarge.status).toBe(200);
        expect(rLarge.headers.get('content-length')).toBe(String(largePayload.length));
        expect(Buffer.from(await rLarge.arrayBuffer()).equals(largePayload)).toBe(true);
      } finally {
        orchestrator.stopAll();
        await orchestrator.settled(4000);
      }
    });
  });

  describe('Client memory bounds and delegated selection listeners', () => {
    it('attaches only 6 global listeners total for 100 reply subscribers and detaches all on unmount', () => {
      const docListeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
      const winListeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
      const add = (map: Map<string, Set<EventListenerOrEventListenerObject>>) => (type: string, fn: EventListenerOrEventListenerObject) => {
        let set = map.get(type);
        if (!set) map.set(type, (set = new Set()));
        set.add(fn);
      };
      const remove =
        (map: Map<string, Set<EventListenerOrEventListenerObject>>) => (type: string, fn: EventListenerOrEventListenerObject) => {
          map.get(type)?.delete(fn);
        };
      const countListeners = (map: Map<string, Set<EventListenerOrEventListenerObject>>) =>
        [...map.values()].reduce((n, s) => n + s.size, 0);

      const hub = createReplySelectionHub({
        doc: {
          addEventListener: add(docListeners) as Document['addEventListener'],
          removeEventListener: remove(docListeners) as Document['removeEventListener'],
        },
        win: {
          addEventListener: add(winListeners) as Window['addEventListener'],
          removeEventListener: remove(winListeners) as Window['removeEventListener'],
          getSelection: () => null,
          innerWidth: 1280,
          innerHeight: 800,
        },
      });

      const unsubs: (() => void)[] = [];
      for (let i = 0; i < 100; i++) {
        unsubs.push(hub.subscribe({ getEl: () => null, onSelection: () => {} }));
      }
      expect(hub.size()).toBe(100);
      expect(hub.isAttached()).toBe(true);
      expect(countListeners(docListeners)).toBe(4);
      expect(countListeners(winListeners)).toBe(2);

      for (const u of unsubs) u();
      expect(hub.size()).toBe(0);
      expect(hub.isAttached()).toBe(false);
      expect(countListeners(docListeners)).toBe(0);
      expect(countListeners(winListeners)).toBe(0);
    });

    it('caps filePlaces and stopMarks LRU maps and prunes dismissed PageAlerts IDs', () => {
      lastPlace.clear();
      for (let i = 0; i < 140; i++) placeFiles(`conv-${i}`, 'cwd', `src/f-${i}.ts`);
      expect(lastPlace.size).toBeLessThanOrEqual(100);
      expect(lastPlace.has('conv-139')).toBe(true);
      expect(lastPlace.has('conv-0')).toBe(false);

      for (let i = 0; i < 250; i++) markStop(`stop-conv-${i}`);
      expect(stopMark('stop-conv-249')).toBe(1);
      expect(stopMark('stop-conv-0')).toBe(0);

      const alerts = new PageAlerts({
        viewing: () => undefined,
        conversation: async (id) => sampleConv(id),
        messages: () => ({ alert: { adjustments: () => '' } }) as never,
        env: {
          prefs: () => ({ notify: false, sound: false, done: true, needs: true }),
          visible: () => true,
          focused: () => true,
          allowed: () => false,
          pushActive: () => false,
          storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } as unknown as Storage,
          now: () => 1000,
          later: () => 0,
          play: () => {},
          show: async () => {},
        },
      });
      alerts.heardProjectAdjustments([{ id: 'adj-1', groupId: 'g1', title: 'P1', text: 't1' }]);
      alerts.heardProjectAdjustments([{ id: 'adj-2', groupId: 'g1', title: 'P1', text: 't2' }]);
      alerts.heardProjectAdjustments([]);
      const adjSet = (alerts as unknown as { adjustments?: Set<string> }).adjustments;
      expect(adjSet?.size).toBe(0);
    });
  });
});
