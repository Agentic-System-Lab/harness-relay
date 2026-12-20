import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Element as HastElement, Root } from 'hast';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkRehype from 'remark-rehype';
import { remarkMath } from '../src/shared/math';
import { findAllQuotes, findQuoteOccurrence } from '../src/shared/review';
import {
  findExistingSideFollowUp,
  isValidSideFollowUpQuote,
  SIDE_FOLLOW_UP_QUESTION_MAX,
  sideFollowUpElementId,
  sideFollowUpMayStart,
  sideFollowUpQuestionCount,
  sideFollowUpSettings,
  sideFollowUpShareThreads,
} from '../src/shared/sideFollowUp';
import type { SideFollowUpThread } from '../src/shared/types';
import {
  appendSideFollowUpDelta,
  formatSideFollowUpMeta,
  hasSideFollowUpMeta,
  markSideFollowUpsInHast,
  resolveSideFollowUpThread,
  selectionPopoverPosition,
  threadsForMessage,
  upsertSideFollowUpMessage,
  upsertSideFollowUpThread,
} from '../src/web/sideFollowUp';
import { SHARE_KEEP_BUTTONS, shareSideFollowUpPanel } from '../src/web/share';
import { createApp } from '../src/server/app';
import { attachmentsDir, sideAttachmentPath, sideAttachmentsDir, sideAttachmentsRoot } from '../src/server/attachments';
import { Hub } from '../src/server/hub';
import { ProviderService } from '../src/server/providers';
import {
  Store,
  agentMessages,
  calls,
  conversation,
  db,
  fake,
  finish,
  orchestrator,
  runners,
  settings,
  store,
} from './orchestrator-harness';

function parseHast(md: string): Root {
  const proc = unified().use(remarkParse).use(remarkGfm).use(remarkMath).use(remarkRehype);
  return proc.runSync(proc.parse(md)) as Root;
}

function collectMarks(root: Root): HastElement[] {
  const out: HastElement[] = [];
  const walk = (node: Root | HastElement) => {
    for (const c of node.children) {
      if (c.type === 'element') {
        if (c.tagName === 'mark') out.push(c);
        walk(c);
      }
    }
  };
  walk(root);
  return out;
}

function hastText(node: Root | HastElement): string {
  let out = '';
  for (const c of node.children) {
    if (c.type === 'text') out += c.value;
    else if (c.type === 'element') out += hastText(c);
  }
  return out;
}

async function waitForSideDone(convId: string, threadId: string): Promise<SideFollowUpThread> {
  for (let i = 0; i < 200; i++) {
    const th = store.get(convId)?.sideFollowUps?.find((x) => x.id === threadId);
    if (th && th.messages.length >= 2 && th.messages.every((m) => m.status !== 'streaming')) return th;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('side follow-up did not finish in time');
}

describe('side follow-up shared logic', () => {
  it('always clamps permission to read-only and approvals to deny', () => {
    for (const cp of ['read-only', 'edit', 'full'] as const) {
      for (const mp of [undefined, 'read-only', 'edit', 'full'] as const) {
        expect(sideFollowUpSettings(cp, mp)).toEqual({ permission: 'read-only', approvals: 'deny' });
      }
    }
  });

  it('validates quotes and finds repeated quote occurrences accurately', () => {
    expect(isValidSideFollowUpQuote('hello')).toBe(true);
    expect(isValidSideFollowUpQuote('   ')).toBe(false);
    expect(isValidSideFollowUpQuote('***')).toBe(false);
    expect(isValidSideFollowUpQuote('a'.repeat(2001))).toBe(false);

    const parts = ['First retry token here, and second retry token later.'];
    const all = findAllQuotes(parts, 'retry token');
    expect(all).toHaveLength(2);
    expect(findQuoteOccurrence(parts, 'retry token', undefined, 0)).toEqual(all[0]);
    expect(findQuoteOccurrence(parts, 'retry token', undefined, 1)).toEqual(all[1]);
    expect(findQuoteOccurrence(parts, 'retry token', undefined, 9)).toEqual(all[0]);
  });

  it('matches existing message and selection threads and counts user questions', () => {
    const threads: SideFollowUpThread[] = [
      {
        id: 't1',
        conversationId: 'c1',
        messageId: 'm1',
        agentId: 'a1',
        agentName: 'Alice',
        provider: 'claude',
        kind: 'message',
        createdAt: 1,
        updatedAt: 2,
        messages: [
          { id: 'u1', threadId: 't1', role: 'user', text: 'Q1', createdAt: 1, status: 'done' },
          { id: 'r1', threadId: 't1', role: 'agent', text: 'A1', createdAt: 2, status: 'done' },
          { id: 'u2', threadId: 't1', role: 'user', text: 'Q2', createdAt: 3, status: 'done' },
        ],
      },
      {
        id: 't2',
        conversationId: 'c1',
        messageId: 'm1',
        agentId: 'a1',
        agentName: 'Alice',
        provider: 'claude',
        kind: 'selection',
        quote: 'retry token',
        quoteOccurrence: 1,
        createdAt: 4,
        updatedAt: 5,
        messages: [{ id: 'u3', threadId: 't2', role: 'user', text: 'Why second?', createdAt: 4, status: 'done' }],
      },
    ];
    expect(sideFollowUpQuestionCount(threads[0])).toBe(2);
    expect(findExistingSideFollowUp(threads, 'm1', 'message')?.id).toBe('t1');
    expect(findExistingSideFollowUp(threads, 'm1', 'selection', 'retry token', 1)?.id).toBe('t2');
    expect(findExistingSideFollowUp(threads, 'm1', 'selection', 'retry token', 0)).toBeUndefined();
    expect(sideFollowUpShareThreads(threads, new Set(['m1']))).toHaveLength(2);
    expect(sideFollowUpShareThreads(threads, new Set(['m-other']))).toHaveLength(0);
  });

  it('positions selection popover within narrow and wide viewports', () => {
    const above = selectionPopoverPosition({ top: 200, bottom: 220, left: 10, width: 40 }, { width: 320, height: 600 });
    expect(above.placement).toBe('above');
    expect(above.left).toBeGreaterThanOrEqual(8);
    expect(above.left + 170).toBeLessThanOrEqual(312);

    const below = selectionPopoverPosition({ top: 10, bottom: 30, left: 280, width: 30 }, { width: 320, height: 600 });
    expect(below.placement).toBe('below');
    expect(below.left).toBeLessThanOrEqual(320 - 170 - 8);
  });
});

describe('side follow-up HAST highlighting & share HTML', () => {
  it('wraps selected passage in clickable <mark>, disambiguates occurrences, avoids nested marks, and leaves input tree immutable', () => {
    const md = 'Use **alpha beta** first, and alpha beta again, plus [alpha beta link](https://example.com) and $x + y$.';
    const tree = parseHast(md);
    const snapshot = structuredClone(tree);

    const marked = markSideFollowUpsInHast(tree, [
      { threadId: 'th-1', quote: 'alpha beta', quoteOccurrence: 1, label: 'Open second', active: false },
      { threadId: 'th-2', quote: 'beta again', quoteOccurrence: 0, label: 'Open overlap', active: true },
    ]);

    // Original tree is never mutated (important for markdownGate cache).
    expect(tree).toEqual(snapshot);

    const marks = collectMarks(marked);
    expect(marks.length).toBeGreaterThanOrEqual(2);
    // No mark nested inside another mark.
    for (const m of marks) {
      expect(collectMarks({ type: 'root', children: m.children })).toHaveLength(0);
    }
    // Active overlap takes priority on shared segment.
    const activeTexts = marks.filter((m) => (m.properties?.className as string[])?.includes('active')).map(hastText);
    expect(activeTexts.join('')).toContain('beta again');
  });

  it('never adds interactive button role to marks inside links', () => {
    const tree = parseHast('Check [important doc](https://example.com) now.');
    const marked = markSideFollowUpsInHast(tree, [
      { threadId: 'th-link', quote: 'important doc', quoteOccurrence: 0, label: 'Open', active: false },
    ]);
    const marks = collectMarks(marked);
    expect(marks).toHaveLength(1);
    expect(marks[0]!.properties?.role).toBeUndefined();
    expect(marks[0]!.properties?.tabIndex).toBeUndefined();
  });

  it('builds zero-JS :target side follow-up panel HTML for shared pages and keeps history button in SHARE_KEEP_BUTTONS', () => {
    expect(SHARE_KEEP_BUTTONS).toContain('follow-up-has-history');
    const html = shareSideFollowUpPanel({
      thread: {
        id: 'th-share',
        conversationId: 'c1',
        messageId: 'm-reply',
        agentId: 'a1',
        agentName: 'Alice',
        provider: 'claude',
        kind: 'selection',
        quote: 'important excerpt',
        quoteOccurrence: 0,
        createdAt: 1,
        updatedAt: 2,
        messages: [],
      },
      messagesHtml: [
        { role: 'user', html: '<p>What does this mean?</p>', status: 'done' },
        { role: 'agent', html: '<p>It explains the retry backoff.</p>', metaText: '1.2s · $0.015 · 200 in / 80 out', status: 'done' },
      ],
      badge: 'Side follow-up',
      selectedTextLabel: 'Selected passage',
      closeLabel: 'Close side follow-up',
      copyNote: 'This is a shared copy',
      stoppedNote: 'Stopped.',
    });
    expect(html).toContain(`id="${sideFollowUpElementId('th-share')}"`);
    expect(html).toContain('href="#msg-m-reply"');
    expect(html).toContain('important excerpt');
    expect(html).toContain('It explains the retry backoff.');
    expect(html).toContain('$0.015');
    expect(html).not.toContain('<script');
  });

  it('formats side follow-up metadata with duration, USD cost when available, and tokens', () => {
    const labels = { tokensIn: (n: string) => `${n} in`, tokensOut: (n: string) => `${n} out` };
    expect(hasSideFollowUpMeta(undefined)).toBe(false);
    expect(hasSideFollowUpMeta({ durationMs: 1200, costUsd: 0.015, inputTokens: 1200, outputTokens: 340 })).toBe(true);
    expect(formatSideFollowUpMeta({ durationMs: 1200, costUsd: 0.015, inputTokens: 1200, outputTokens: 340 }, labels)).toBe(
      '1.2s · $0.015 · 1.2k in / 340 out',
    );
    // Omits cost when provider does not report it.
    expect(formatSideFollowUpMeta({ durationMs: 800, inputTokens: 100, outputTokens: 50 }, labels)).toBe('800ms · 100 in / 50 out');
    // Shows zero cost explicitly when reported as 0, and ignores non-finite values.
    expect(formatSideFollowUpMeta({ durationMs: 500, costUsd: 0 }, labels)).toBe('500ms · $0.000');
    expect(formatSideFollowUpMeta({ durationMs: 500, costUsd: Number.NaN }, labels)).toBe('500ms');
  });

  it('updates client side follow-up state helpers immutably', () => {
    const base: SideFollowUpThread = {
      id: 't1',
      conversationId: 'c1',
      messageId: 'm1',
      agentId: 'a1',
      agentName: 'Alice',
      provider: 'claude',
      kind: 'message',
      createdAt: 1,
      updatedAt: 1,
      messages: [],
    };
    const s1 = upsertSideFollowUpThread(undefined, base);
    const s2 = upsertSideFollowUpMessage(s1, 't1', { id: 'u1', threadId: 't1', role: 'user', text: 'Hi', createdAt: 2, status: 'done' });
    const s3 = upsertSideFollowUpMessage(s2, 't1', {
      id: 'a1',
      threadId: 't1',
      role: 'agent',
      text: 'Hel',
      createdAt: 3,
      status: 'streaming',
    });
    const s4 = appendSideFollowUpDelta(s3, 't1', 'a1', 'lo');
    expect(s4[0]!.messages[1]!.text).toBe('Hello');
    expect(resolveSideFollowUpThread(s4, { messageId: 'm1', kind: 'message' })?.id).toBe('t1');
    expect(threadsForMessage(s4, 'm1').messageThread?.id).toBe('t1');
  });
});

describe('side follow-up orchestrator, isolation, persistence, and HTTP API', () => {
  it('runs whole-reply and selection side follow-ups read-only, persists them, and keeps them invisible to main chat and teammates', async () => {
    const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'full' });
    fake.reply = (name) =>
      name === 'Alice' ? 'Check LOGIN_TIMEOUT in the gateway and retry backoff in the client.' : 'Looks good from Bob.';
    await orchestrator.send(conv.id, 'Investigate login issues');
    await finish(conv.id);
    const aliceReply = agentMessages(conv).find((m) => m.agentName === 'Alice')!;
    const mainCountBefore = conv.messages.length;
    const aliceSessionBefore = conv.agentState[aliceReply.author.kind === 'agent' ? aliceReply.author.agentId : '']?.sessionId;
    const aliceSeenBefore = [...(conv.agentState[aliceReply.author.kind === 'agent' ? aliceReply.author.agentId : '']?.seen ?? [])];

    calls.length = 0;
    fake.reply = () => 'SECRET_SIDE_ANSWER: backoff doubles up to 30s.';
    const whole = await orchestrator.sendSideFollowUp(conv.id, {
      messageId: aliceReply.id,
      kind: 'message',
      text: 'SECRET_SIDE_QUESTION: explain your whole reply',
    });
    const wholeThread = await waitForSideDone(conv.id, whole.threadId);
    expect(wholeThread.kind).toBe('message');
    expect(wholeThread.messages.map((m) => [m.role, m.text])).toEqual([
      ['user', 'SECRET_SIDE_QUESTION: explain your whole reply'],
      ['agent', 'SECRET_SIDE_ANSWER: backoff doubles up to 30s.'],
    ]);
    // Ran strictly read-only with no approval callback and isolated stateKey even in a full-permission conversation!
    expect(calls).toHaveLength(1);
    expect(calls[0]!.permission).toBe('read-only');
    expect(calls[0]!.asksApproval).toBeFalsy();
    expect(calls[0]!.stateKey).toBe(`side.${conv.id}.${whole.threadId}`);
    expect(calls[0]!.sessionId).toBeUndefined();

    // Selection follow-up on a specific passage of the same reply.
    calls.length = 0;
    fake.reply = () => 'LOGIN_TIMEOUT triggers after 15 seconds.';
    const sel = await orchestrator.sendSideFollowUp(conv.id, {
      messageId: aliceReply.id,
      kind: 'selection',
      quote: 'LOGIN_TIMEOUT',
      quoteOccurrence: 0,
      text: 'How many seconds?',
    });
    const selThread = await waitForSideDone(conv.id, sel.threadId);
    expect(selThread.kind).toBe('selection');
    expect(selThread.quote).toBe('LOGIN_TIMEOUT');
    expect(calls[0]!.prompt).toContain('<selected_excerpt>\nLOGIN_TIMEOUT\n</selected_excerpt>');

    // Main conversation messages and Alice's main session/seen are 100% untouched!
    expect(conv.messages).toHaveLength(mainCountBefore);
    const aliceId = aliceReply.author.kind === 'agent' ? aliceReply.author.agentId : '';
    expect(conv.agentState[aliceId]?.sessionId).toBe(aliceSessionBefore);
    expect(conv.agentState[aliceId]?.seen).toEqual(aliceSeenBefore);

    // Subsequent main-chat turn: neither Alice nor Bob receives anything from side follow-ups!
    calls.length = 0;
    fake.reply = () => 'Continuing main work.';
    await orchestrator.send(conv.id, 'Now summarize next steps for everyone');
    await finish(conv.id);
    expect(calls.length).toBeGreaterThanOrEqual(2);
    for (const c of calls) {
      expect(c.prompt).not.toContain('SECRET_SIDE_QUESTION');
      expect(c.prompt).not.toContain('SECRET_SIDE_ANSWER');
      expect(c.prompt).not.toContain('How many seconds?');
    }

    // Re-loading from SQLite preserves both side follow-up threads and their messages.
    const reloaded = new Store(db).get(conv.id)!;
    expect(reloaded.sideFollowUps).toHaveLength(2);
    expect(reloaded.sideFollowUps!.find((t) => t.id === whole.threadId)?.messages).toHaveLength(2);
    expect(reloaded.sideFollowUps!.find((t) => t.id === sel.threadId)?.quote).toBe('LOGIN_TIMEOUT');
    // Side follow-up usage counts toward conversationUsage so soft budgets cannot be bypassed.
    const agentSideMsg = wholeThread.messages[1]!;
    agentSideMsg.meta = { durationMs: 50, costUsd: 0.07, inputTokens: 200, outputTokens: 80 };
    store.saveSideFollowUpMessage(conv.id, agentSideMsg, 1);
    const usage = store.conversationUsage(conv.id);
    expect(usage.costUsd).toBeGreaterThanOrEqual(0.07);
    expect(usage.totalTokens).toBeGreaterThanOrEqual(280);
  });

  it('reuses existing thread for same message or same selection, supports stop, and cleans up on retry/delete', async () => {
    const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'read-only' });
    fake.reply = () => 'Initial reply with alpha and beta.';
    await orchestrator.send(conv.id, 'Start');
    await finish(conv.id);
    // Non-existent side root must not be added to protectedPaths (Linux sandboxes may refuse non-existent paths).
    expect(calls.at(-1)!.protectedPaths ?? []).not.toContain(sideAttachmentsRoot(conv.id));
    const reply = agentMessages(conv)[0]!;

    fake.reply = () => 'First answer.';
    const first = await orchestrator.sendSideFollowUp(conv.id, { messageId: reply.id, kind: 'message', text: 'First?' });
    await waitForSideDone(conv.id, first.threadId);

    fake.reply = () => 'Second answer.';
    const second = await orchestrator.sendSideFollowUp(conv.id, { messageId: reply.id, kind: 'message', text: 'Second?' });
    expect(second.threadId).toBe(first.threadId);
    const th = await waitForSideDone(conv.id, second.threadId);
    expect(th.messages).toHaveLength(4);

    // Stopping an in-flight side follow-up marks it aborted and rejects concurrent sends while busy.
    let release!: () => void;
    fake.gate = new Promise((r) => (release = r));
    try {
      const third = await orchestrator.sendSideFollowUp(conv.id, { messageId: reply.id, threadId: first.threadId, text: 'Third?' });
      await expect(
        orchestrator.sendSideFollowUp(conv.id, { messageId: reply.id, threadId: first.threadId, text: 'Concurrent?' }),
      ).rejects.toMatchObject({ status: 409 });
      expect(orchestrator.stopSideFollowUp(conv.id, third.threadId)).toBe(true);
    } finally {
      release();
    }
    const afterStop = await waitForSideDone(conv.id, first.threadId);
    expect(afterStop.messages.at(-1)?.status).toBe('aborted');

    // Retrying the main reply drops its attached side follow-ups cleanly.
    await orchestrator.retry(conv.id, reply.id);
    await finish(conv.id);
    expect(conv.sideFollowUps ?? []).toHaveLength(0);
    expect(new Store(db).get(conv.id)!.sideFollowUps ?? []).toHaveLength(0);
  });

  it('enforces validation and gates through HTTP API routes and refuses independent-topic background replies', async () => {
    const app = createApp({ auth: null, store, orchestrator, settings, hub: new Hub(), providers: new ProviderService(settings) });
    const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'read-only' });
    fake.reply = () => 'Original reply text.';
    await orchestrator.send(conv.id, 'Question');
    await finish(conv.id);
    const reply = agentMessages(conv)[0]!;

    const post = (convId: string, payload: Record<string, unknown>) =>
      app.request(`/api/conversations/${convId}/side-follow-ups`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Host: 'localhost:8787', Origin: 'http://localhost:8787' },
        body: JSON.stringify(payload),
      });

    // Empty text -> 400
    expect((await post(conv.id, { messageId: reply.id, text: '   ' })).status).toBe(400);
    // Selection without quote -> 400
    expect((await post(conv.id, { messageId: reply.id, kind: 'selection', text: 'Why?' })).status).toBe(400);
    // Unknown messageId -> 409
    expect((await post(conv.id, { messageId: 'missing', text: 'Why?' })).status).toBe(409);

    // Valid selection request -> 202
    const ok = await post(conv.id, { messageId: reply.id, kind: 'selection', quote: 'Original reply', text: 'Elaborate?' });
    expect(ok.status).toBe(202);
    const body = (await ok.json()) as { ok: true; threadId: string };
    await waitForSideDone(conv.id, body.threadId);

    // Independent topic copied background reply is refused (409).
    const topic = await orchestrator.branch(conv.id, reply.id, 'topic');
    const copiedReply = agentMessages(topic)[0]!;
    expect((await post(topic.id, { messageId: copiedReply.id, text: 'Why?' })).status).toBe(409);

    // Soft budget exceeded refuses side follow-ups (409 BUDGET_EXCEEDED) without polluting main chat.
    const conv2 = conversation({ mode: 'roundtable', rounds: 1, permission: 'read-only' });
    await orchestrator.send(conv2.id, 'Spend some budget');
    await finish(conv2.id);
    const r2 = agentMessages(conv2)[0]!;
    r2.meta = { durationMs: 20, costUsd: 0.05, inputTokens: 100, outputTokens: 50 };
    store.saveMessage(conv2.id, r2, true);
    const msgBefore = conv2.messages.length;
    conv2.budget = { maxCostUsd: 0.01 };
    const over = await post(conv2.id, { messageId: r2.id, text: 'Over budget?' });
    expect(over.status).toBe(409);
    expect(conv2.messages.length).toBe(msgBefore);
  });

  it('supports isolated file and image attachments in side follow-ups (including attachment-only) and cleans them on retry', async () => {
    const app = createApp({ auth: null, store, orchestrator, settings, hub: new Hub(), providers: new ProviderService(settings) });
    const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'read-only' });
    fake.reply = () => 'Initial reply for attachment test.';
    await orchestrator.send(conv.id, 'Start');
    await finish(conv.id);
    // Non-existent side root must not be added to protectedPaths (Linux sandboxes may refuse non-existent paths).
    expect(calls.at(-1)!.protectedPaths ?? []).not.toContain(sideAttachmentsRoot(conv.id));
    const reply = agentMessages(conv)[0]!;

    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
    const notesBase64 = Buffer.from('SECRET_SIDE_NOTE_CONTENT', 'utf8').toString('base64');

    // Attachment-only side follow-up succeeds (202) and writes into an isolated side folder.
    const res = await app.request(`/api/conversations/${conv.id}/side-follow-ups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Host: 'localhost:8787', Origin: 'http://localhost:8787' },
      body: JSON.stringify({
        messageId: reply.id,
        text: '',
        attachments: [
          { name: 'screen.png', mimeType: 'image/png', data: pngBase64 },
          { name: 'side-note.txt', mimeType: 'text/plain', data: notesBase64 },
        ],
      }),
    });
    expect(res.status).toBe(202);
    const { threadId } = (await res.json()) as { ok: true; threadId: string };
    const thread = await waitForSideDone(conv.id, threadId);

    const userMsg = thread.messages[0]!;
    expect(userMsg.attachments).toHaveLength(2);
    const imgPart = userMsg.attachments!.find((a) => a.name === 'screen.png')!;
    const txtPart = userMsg.attachments!.find((a) => a.name === 'side-note.txt')!;

    // Stored in isolated side attachments dir, NOT main conversation attachments dir.
    const sideDir = sideAttachmentsDir(conv.id, threadId);
    expect(existsSync(sideDir)).toBe(true);
    expect(existsSync(attachmentsDir(conv.id))).toBe(false);

    // Runner received the isolated attachmentsDir and inline image path.
    const sideCall = calls.at(-1)!;
    expect(sideCall.attachmentsDir).toBe(sideDir);
    expect(sideCall.images?.map((i) => i.mimeType)).toEqual(['image/png']);
    expect(sideCall.prompt).toContain('side-note.txt');

    // Attachment download endpoint serves both files with sandbox CSP.
    const dl = await app.request(`/api/conversations/${conv.id}/attachments/${txtPart.id}`, {
      headers: { Host: 'localhost:8787' },
    });
    expect(dl.status).toBe(200);
    expect(dl.headers.get('content-security-policy')).toContain('sandbox');
    expect(await dl.text()).toBe('SECRET_SIDE_NOTE_CONTENT');

    const imgRes = await app.request(`/api/conversations/${conv.id}/attachments/${imgPart.id}`, {
      headers: { Host: 'localhost:8787' },
    });
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get('content-type')).toBe('image/png');

    // Persists across reload.
    const reloaded = new Store(db).get(conv.id)!;
    expect(reloaded.sideFollowUps?.[0]?.messages[0]?.attachments?.map((a) => a.name)).toEqual(['screen.png', 'side-note.txt']);

    // Main-chat turn does NOT receive the side attachments dir or names, and protects existing side root on non-Windows.
    const beforeMain = calls.length;
    await orchestrator.send(conv.id, 'Main chat question');
    await finish(conv.id);
    for (const c of calls.slice(beforeMain)) {
      expect(c.attachmentsDir).not.toBe(sideDir);
      expect(c.prompt).not.toContain('side-note.txt');
      if (process.platform !== 'win32') expect(c.protectedPaths).toContain(sideAttachmentsRoot(conv.id));
    }

    // Retrying the main reply removes the isolated side attachments directory from disk.
    await orchestrator.retry(conv.id, reply.id);
    await finish(conv.id);
    expect(existsSync(sideDir)).toBe(false);
  });

  it('handles retry while a side follow-up is in flight without FK crashes or unhandled rejections, and enforces runNative() read-only subagent policy', async () => {
    const origCodex = runners.codex;
    runners.codex = runners.claude;
    try {
      // 1. P1 #2 regression: codex subagents are full-access-only; a side follow-up on a full-access chat
      // must still resolve nativeOff via runNative(..., 'read-only') and keep 'subagents' disabled.
      const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'full' });
      conv.agents = [{ id: 'dev', name: 'Dev', provider: 'codex', role: 'Engineer' }];
      store.saveMeta(conv);
      fake.reply = () => 'Codex full-access reply.';
      await orchestrator.send(conv.id, 'Initial prompt');
      await finish(conv.id);
      const mainCall = calls.at(-1)!;
      expect(mainCall.permission).toBe('full');
      expect(mainCall.nativeOff ?? []).not.toContain('subagents');
      const codexReply = agentMessages(conv)[0]!;
      expect(codexReply).toBeDefined();

      const first = await orchestrator.sendSideFollowUp(conv.id, { messageId: codexReply.id, text: 'Check subagent policy' });
      await waitForSideDone(conv.id, first.threadId);
      const sideCall = calls.at(-1)!;
      expect(sideCall.permission).toBe('read-only');
      expect(sideCall.nativeOff).toContain('subagents');

      // 2. P1 #1 regression: retrying the parent reply WHILE a side follow-up turn (with an attachment) is in flight
      // must abort cleanly without SQLITE_CONSTRAINT_FOREIGNKEY or unhandled Promise rejection, and clean up disk files.
      let release!: () => void;
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const prevGate = fake.gate;
      fake.gate = gate;
      const rejections: unknown[] = [];
      const onRejection = (reason: unknown) => rejections.push(reason);
      process.on('unhandledRejection', onRejection);
      let sideDir = '';
      try {
        const inflight = await orchestrator.sendSideFollowUp(conv.id, {
          messageId: codexReply.id,
          text: 'In-flight question during retry',
          attachments: [{ name: 'inflight.txt', mimeType: 'text/plain', data: Buffer.from('temp').toString('base64') }],
        });
        sideDir = sideAttachmentsDir(conv.id, inflight.threadId);
        expect(existsSync(sideDir)).toBe(true);

        // Clear gate so the retry turn itself completes immediately, then release the aborted side turn.
        fake.gate = Promise.resolve();
        await orchestrator.retry(conv.id, codexReply.id);
        release();
        await finish(conv.id);
        await orchestrator.settled(2_000);
      } finally {
        fake.gate = prevGate;
        release();
        process.off('unhandledRejection', onRejection);
      }
      expect(rejections).toEqual([]);
      expect(conv.sideFollowUps ?? []).toHaveLength(0);
      expect(new Store(db).get(conv.id)!.sideFollowUps ?? []).toHaveLength(0);
      expect(existsSync(sideDir)).toBe(false);
    } finally {
      runners.codex = origCodex;
    }
  });

  it('gate rejects every invalid precondition in sideFollowUpMayStart', () => {
    const base = {
      replyExists: true,
      isAgentReply: true,
      isDone: true,
      isPassed: false,
      hasReplyText: true,
      afterCutoff: true,
      memberPresent: true,
      hasQuestion: true,
      isSelection: false,
      hasValidQuote: false,
      threadBusy: false,
      convDeleted: false,
      budgetExceeded: false,
    };
    expect(sideFollowUpMayStart(base)).toBe(true);
    expect(sideFollowUpMayStart({ ...base, isSelection: true, hasValidQuote: true })).toBe(true);
    expect(sideFollowUpMayStart({ ...base, isSelection: true, hasValidQuote: false })).toBe(false);
    expect(sideFollowUpMayStart({ ...base, threadBusy: true })).toBe(false);
    expect(sideFollowUpMayStart({ ...base, budgetExceeded: true })).toBe(false);
    expect(sideFollowUpMayStart({ ...base, afterCutoff: false })).toBe(false);
  });

  it('edits and resends a side follow-up question, resets CLI session, cleans dropped attachments, enforces gates, and persists cost', async () => {
    const app = createApp({ auth: null, store, orchestrator, settings, hub: new Hub(), providers: new ProviderService(settings) });
    const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'full' });
    fake.reply = () => 'Main reply about retry backoff and cache TTL.';
    await orchestrator.send(conv.id, 'Explain retry and cache');
    await finish(conv.id);
    const reply = agentMessages(conv)[0]!;
    const mainCountBefore = conv.messages.length;

    const putResend = (convId: string, threadId: string, sideMessageId: string, payload: Record<string, unknown>) =>
      app.request(`/api/conversations/${convId}/side-follow-ups/${threadId}/messages/${sideMessageId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Host: 'localhost:8787', Origin: 'http://localhost:8787' },
        body: JSON.stringify(payload),
      });

    // Turn 1 with attachment 1 and reported runner usage/cost.
    fake.runUsage = { costUsd: 0.02, inputTokens: 150, outputTokens: 45 };
    fake.reply = () => 'Answer 1 about backoff.';
    const first = await orchestrator.sendSideFollowUp(conv.id, {
      messageId: reply.id,
      kind: 'message',
      text: 'Question 1 original',
      attachments: [{ name: 'first.txt', mimeType: 'text/plain', data: Buffer.from('FILE_ONE').toString('base64') }],
    });
    const th1 = await waitForSideDone(conv.id, first.threadId);
    expect(th1.messages[1]!.meta?.costUsd).toBe(0.02);
    const firstFile = th1.messages[0]!.attachments![0]!;
    expect(existsSync(sideAttachmentPath(conv.id, first.threadId, firstFile))).toBe(true);
    // Simulate a persisted CLI session id on the side thread.
    store.saveSideFollowUpSession(conv.id, first.threadId, 'side-sess-1');

    // Turn 2 with attachment 2.
    fake.reply = () => 'Answer 2 about cache TTL.';
    const second = await orchestrator.sendSideFollowUp(conv.id, {
      messageId: reply.id,
      threadId: first.threadId,
      text: 'Question 2 original',
      attachments: [{ name: 'second.txt', mimeType: 'text/plain', data: Buffer.from('FILE_TWO').toString('base64') }],
    });
    const th2 = await waitForSideDone(conv.id, first.threadId);
    expect(th2.messages).toHaveLength(4);
    const secondFile = th2.messages[2]!.attachments![0]!;
    expect(existsSync(sideAttachmentPath(conv.id, first.threadId, secondFile))).toBe(true);

    // Validation errors on PUT resend: non-string text -> 400, oversized text -> 400, unknown thread -> 404, agent message id -> 404.
    expect((await putResend(conv.id, first.threadId, second.userMessageId, { text: 123 })).status).toBe(400);
    expect(
      (await putResend(conv.id, first.threadId, second.userMessageId, { text: 'a'.repeat(SIDE_FOLLOW_UP_QUESTION_MAX + 1) })).status,
    ).toBe(400);
    expect((await putResend(conv.id, 'no-such-thread', second.userMessageId, { text: 'Edited' })).status).toBe(404);
    expect((await putResend(conv.id, first.threadId, second.agentMessageId, { text: 'Edited' })).status).toBe(404);

    // Edit Question 2: keeps Turn 1, keeps Question 2's attachment, resets CLI session (fresh prompt with Turn 1 only, no old Question 2/Answer 2).
    calls.length = 0;
    fake.reply = () => 'Answer 2 revised.';
    const edit2Res = await putResend(conv.id, first.threadId, second.userMessageId, { text: 'Question 2 edited' });
    expect(edit2Res.status).toBe(202);
    const afterEdit2 = await waitForSideDone(conv.id, first.threadId);
    expect(afterEdit2.messages[3]!.meta?.costUsd).toBe(0.02);
    expect(afterEdit2.messages.map((m) => [m.role, m.text])).toEqual([
      ['user', 'Question 1 original'],
      ['agent', 'Answer 1 about backoff.'],
      ['user', 'Question 2 edited'],
      ['agent', 'Answer 2 revised.'],
    ]);
    expect(afterEdit2.messages[2]!.attachments?.map((a) => a.name)).toEqual(['second.txt']);
    expect(existsSync(sideAttachmentPath(conv.id, first.threadId, secondFile))).toBe(true);
    // Ran fresh (no stale sessionId), strictly read-only, with Turn 1 in history and without old Turn 2.
    expect(calls).toHaveLength(1);
    expect(calls[0]!.permission).toBe('read-only');
    expect(calls[0]!.asksApproval).toBeFalsy();
    expect(calls[0]!.sessionId).toBeUndefined();
    expect(calls[0]!.prompt).toContain('Question 1 original');
    expect(calls[0]!.prompt).toContain('Answer 1 about backoff.');
    expect(calls[0]!.prompt).toContain('Question 2 edited');
    expect(calls[0]!.prompt).not.toContain('Question 2 original');
    expect(calls[0]!.prompt).not.toContain('Answer 2 about cache TTL.');

    // Edit Question 1: drops Turn 2 AND deletes second.txt from disk while keeping first.txt!
    calls.length = 0;
    fake.reply = () => 'Answer 1 revised.';
    const edit1Res = await putResend(conv.id, first.threadId, first.userMessageId, { text: 'Question 1 edited' });
    expect(edit1Res.status).toBe(202);
    const afterEdit1 = await waitForSideDone(conv.id, first.threadId);
    expect(afterEdit1.messages[1]!.meta?.costUsd).toBe(0.02);
    expect(afterEdit1.messages.map((m) => [m.role, m.text])).toEqual([
      ['user', 'Question 1 edited'],
      ['agent', 'Answer 1 revised.'],
    ]);
    expect(afterEdit1.messages[0]!.attachments?.map((a) => a.name)).toEqual(['first.txt']);
    expect(existsSync(sideAttachmentPath(conv.id, first.threadId, firstFile))).toBe(true);
    expect(existsSync(sideAttachmentPath(conv.id, first.threadId, secondFile))).toBe(false);
    expect(calls[0]!.prompt).not.toContain('Question 1 original');
    expect(calls[0]!.prompt).not.toContain('Question 2 edited');

    // Empty text is allowed when the edited question still has attachments, and rejected when it has none.
    const editAttachOnly = await putResend(conv.id, first.threadId, afterEdit1.messages[0]!.id, { text: '   ' });
    expect(editAttachOnly.status).toBe(202);
    await waitForSideDone(conv.id, first.threadId);

    const textOnly = await orchestrator.sendSideFollowUp(conv.id, {
      messageId: reply.id,
      threadId: first.threadId,
      text: 'Text-only question',
    });
    await waitForSideDone(conv.id, first.threadId);
    expect((await putResend(conv.id, first.threadId, textOnly.userMessageId, { text: '   ' })).status).toBe(400);

    // Budget exceeded refuses PUT resend (409 BUDGET_EXCEEDED).
    conv.budget = { maxCostUsd: 0.001 };
    const overBudget = await putResend(conv.id, first.threadId, textOnly.userMessageId, { text: 'Over budget edit' });
    expect(overBudget.status).toBe(409);
    conv.budget = undefined;

    // Concurrent edit while thread is busy returns 409.
    let release!: () => void;
    fake.gate = new Promise((r) => (release = r));
    try {
      const inflight = await orchestrator.sendSideFollowUp(conv.id, {
        messageId: reply.id,
        threadId: first.threadId,
        text: 'Busy turn',
      });
      expect((await putResend(conv.id, first.threadId, textOnly.userMessageId, { text: 'While busy' })).status).toBe(409);
      orchestrator.stopSideFollowUp(conv.id, inflight.threadId);
    } finally {
      release();
    }
    await waitForSideDone(conv.id, first.threadId);

    // Main conversation is untouched and edited thread (including persisted costUsd) survives SQLite reload.
    expect(conv.messages).toHaveLength(mainCountBefore);
    const reloaded = new Store(db).get(conv.id)!;
    const reloadedThread = reloaded.sideFollowUps!.find((t) => t.id === first.threadId)!;
    expect(reloadedThread.messages[0]!.attachments?.map((a) => a.name)).toEqual(['first.txt']);
    expect(reloadedThread.messages[1]!.meta?.costUsd).toBe(0.02);
    expect(reloadedThread.messages.some((m) => m.text === 'Question 1 original')).toBe(false);
    expect(reloadedThread.messages.some((m) => m.text === 'Question 2 edited')).toBe(false);
  });
});
