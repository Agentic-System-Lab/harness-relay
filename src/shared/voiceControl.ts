// Pure voice-control primitives shared by the server, client, and Realtime WebRTC bridge:
// deterministic bilingual command parsing, tool schemas, safety guards, stale-context checks,
// speech summary formatting, and keyboard shortcut matching.

import type { ChatMessage, Conversation, HostCopilotMode, Lang, VoiceCommand, VoiceForbiddenAction, VoiceShortcut } from './types';
import { VOICE_SHORTCUTS } from './types';

/** Snapshot captured when voice input starts, used to drop stale commands after switching chats or pressing Stop. */
export interface VoiceContextSnapshot {
  conversationId?: string;
  routeVersion: number;
  stopCount: number;
}

/** A pending approval extracted from a conversation for unambiguous single-use voice confirmation. */
export interface PendingVoiceApproval {
  conversationId: string;
  conversationTitle: string;
  approvalId: string;
  agentName: string;
  title: string;
  detail: string;
  flagged: boolean;
}

/** A pending item waiting for the user across a conversation. */
export interface PendingVoiceItem {
  kind: 'approval' | 'outbox' | 'plan' | 'handover' | 'question';
  conversationId: string;
  conversationTitle: string;
  anchor: string;
  agentName: string;
  summary: string;
  approvalId?: string;
  messageId?: string;
}

/** Result of checking whether a voice command may execute an approval. */
export type VoiceApprovalCheck =
  | { ok: true; target: PendingVoiceApproval; always: false }
  | { ok: false; reason: 'stale' | 'none' | 'ambiguous' | 'always_forbidden'; candidates?: PendingVoiceApproval[] };

/** Remove trailing sentence punctuation and collapse whitespace. */
export function cleanVoiceText(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[。．.！!？?，,；;]+$/u, '')
    .trim();
}

/**
 * Deterministic bilingual (zh-TW / en) voice command parser.
 * Runs locally with zero network calls and enforces forbidden-action detection first.
 */
export function parseVoiceCommand(rawText: string): VoiceCommand {
  const text = cleanVoiceText(rawText);
  if (!text) return { type: 'unknown', text: '' };

  // 1. Explicit forbidden voice actions (always require clicking on screen).
  if (
    /(?:刪除|刪掉|移除)(?:這個|目前|此|該)?(?:對話|聊天|任務)|delete\s+(?:this\s+|the\s+|current\s+)?(?:chat|conversation)/iu.test(text)
  ) {
    return { type: 'forbidden', action: 'delete_conversation' };
  }
  if (/(?:確認|幫我|直接)?(?:寄出|發送郵件|送出寄件|送出外寄|寄信給)|(?:confirm|send)\s+(?:the\s+)?(?:outbox|email|mail)/iu.test(text)) {
    return { type: 'forbidden', action: 'send_outbox' };
  }
  if (/(?:一律|永遠|總是|全部)(?:允許|核准|同意|放行)|always\s+(?:allow|approve)/iu.test(text)) {
    return { type: 'forbidden', action: 'approve_always' };
  }

  // 1.5 Host Desktop Co-pilot quick bilingual rules (executed only when Labs Host Co-pilot is enabled).
  if (/^(?:桌面)?(?:急停|緊急停止|停止控制|停手)|emergency\s+stop(?:\s+desktop)?$/iu.test(text)) {
    return { type: 'host_emergency_stop' };
  }
  if (/^(?:列出|看看|有哪些)(?:桌面)?視窗|(?:list|show)\s+(?:desktop\s+)?windows$/iu.test(text)) {
    return { type: 'host_list_windows' };
  }
  if (
    /^(?:看看|看一下|觀察|截圖)(?:目前)?(?:桌面|螢幕|畫面|視窗)|^(?:see|inspect|look\s+at)\s+(?:the\s+)?(?:screen|window)$/iu.test(text)
  ) {
    return { type: 'host_see_screen' };
  }
  const clickZh = text.match(/^(?:請)?(?:幫我)?(?:雙擊|點兩下|右鍵點擊|點擊|按一下|按下)\s*(.+)$/u);
  if (clickZh?.[1]?.trim()) {
    const double = /(?:雙擊|點兩下)/u.test(text);
    const right = /右鍵/u.test(text);
    return { type: 'host_click', target: clickZh[1].trim(), ...(double ? { double: true } : {}), ...(right ? { button: 'right' } : {}) };
  }
  const clickEn = text.match(/^(?:please\s+)?(double\s+click|right\s+click|click)\s+(?:on\s+)?(.+)$/iu);
  if (clickEn?.[2]?.trim()) {
    const verb = clickEn[1]!.toLowerCase();
    return {
      type: 'host_click',
      target: clickEn[2].trim(),
      ...(verb.startsWith('double') ? { double: true } : {}),
      ...(verb.startsWith('right') ? { button: 'right' } : {}),
    };
  }
  if (/^(?:向下|往下)(?:捲動|滾動|滑動)|^scroll\s+down$/iu.test(text)) {
    return { type: 'host_scroll', direction: 'down', amount: 420 };
  }
  if (/^(?:向上|往上)(?:捲動|滾動|滑動)|^scroll\s+up$/iu.test(text)) {
    return { type: 'host_scroll', direction: 'up', amount: 420 };
  }

  // 2. Stop running conversation.
  if (
    /^(?:請)?(?:停止|停下來|停掉|別跑了|中止|取消執行)(?:(?:這個|目前|此|該|當前)(?:對話)?(?:的)?)?(?:對話|任務|工作|執行|團隊)?$/iu.test(
      text,
    ) ||
    /^(?:please\s+)?(?:stop|abort|cancel)(?:\s+(?:this|the|current))?(?:\s+(?:chat|conversation|task|run|team|work))?$/iu.test(text)
  ) {
    return { type: 'stop_conversation' };
  }
  const stopNamedZh = text.match(/^(?:請)?(?:停止|停掉|中止)(.+?)(?:那個|這個)?(?:的)?(?:對話|任務|工作)$/u);
  if (stopNamedZh?.[1]?.trim()) {
    const q = stopNamedZh[1].trim();
    if (!/^(?:這個|目前|此|該|當前)(?:對話)?$/u.test(q)) return { type: 'stop_conversation', query: q };
    return { type: 'stop_conversation' };
  }
  const stopNamedEn = text.match(/^(?:please\s+)?stop\s+(?:the\s+)?(.+?)\s+(?:chat|conversation|task)$/iu);
  if (stopNamedEn?.[1]?.trim()) {
    const q = stopNamedEn[1].trim();
    if (!/^(?:this|current)$/iu.test(q)) return { type: 'stop_conversation', query: q };
    return { type: 'stop_conversation' };
  }

  // 3. Confirm / decline pending team design.
  if (
    /^(?:請)?(?:接受|確認|同意|採用)(?:這個)?(?:團隊|組隊|團隊設計|方案)$/iu.test(text) ||
    /^(?:accept|confirm|approve)\s+(?:the\s+)?(?:team|team\s+design|plan)$/iu.test(text)
  ) {
    return { type: 'confirm_team', accept: true };
  }
  if (
    /^(?:請)?(?:拒絕|不要|取消)(?:這個)?(?:團隊|組隊|團隊設計)$/iu.test(text) ||
    /^(?:decline|reject)\s+(?:the\s+)?(?:team|team\s+design|plan)$/iu.test(text)
  ) {
    return { type: 'confirm_team', accept: false };
  }

  // 4. Single-use approval / denial (never persistent allow rules).
  if (
    /^(?:請)?(?:單次|這次|僅這次)?(?:允許|核准|同意|放行|通過)(?:這次|一次|這個請求|權限|操作)?$/iu.test(text) ||
    /^(?:allow|approve)(?:\s+once|\s+this|\s+request|\s+permission)?$/iu.test(text)
  ) {
    return { type: 'approve_once', allow: true };
  }
  if (
    /^(?:請)?(?:拒絕|不同意|不允許|駁回)(?:這次|一次|這個請求|權限|操作)?$/iu.test(text) ||
    /^(?:deny|reject|decline)(?:\s+this|\s+request|\s+approval|\s+permission)?$/iu.test(text)
  ) {
    return { type: 'approve_once', allow: false };
  }

  // 5. Open a waiting decision card (must come before generic open/switch).
  if (
    /(?:打開|前往|跳到|去看)(?:待核准|待決|需要我決定|核准卡片|決定卡)(?:的)?(?:項目|卡片)?/iu.test(text) ||
    /^(?:open|show|go\s+to)\s+(?:the\s+)?(?:approval|decision|pending\s+(?:item|approval|decision))s?$/iu.test(text)
  ) {
    return { type: 'open_decision' };
  }

  // 6. List waiting decisions across conversations.
  if (
    /(?:現在)?(?:有哪些事|有什麼事|什麼事|誰|有沒有事)(?:正在|在)?等我|(?:列出|查看|看看|顯示)?(?:所有)?(?:待決|待核准|需要我決定|等待我|等我處理)(?:的)?(?:項目|事項|卡片)?|(?:what(?:'s| is)\s+waiting|waiting\s+(?:for\s+me|decisions?)|pending\s+(?:approvals?|decisions?|items?))/iu.test(
      text,
    )
  ) {
    return { type: 'list_waiting' };
  }

  // 7. Read latest reply / summary.
  if (
    /(?:讀|唸|念|講|說|報告|摘要|總結)(?:一下|出|給我聽)?(?:最新|最後|剛才|剛剛|團隊)?(?:的)?(?:回覆|回答|結果|內容|摘要|進度)|(?:團隊|他們)(?:剛才|剛剛)?說了什麼|(?:read|summarize|tell\s+me)\s+(?:the\s+)?(?:latest|last)\s+(?:reply|response|message|answer|summary)|what\s+did\s+(?:the\s+)?team\s+say/iu.test(
      text,
    )
  ) {
    return { type: 'read_latest_reply' };
  }

  // 8. New chat (optionally with an initial prompt).
  const newChatZh = text.match(
    /^(?:請)?(?:開|開啟|建立|開始)(?:一個)?新(?:的)?對話(?:[，,：:\s]*(?:並|然後)?(?:問|說|幫我)?[，,：:\s]*(.+))?$/u,
  );
  if (newChatZh) {
    const prompt = newChatZh[1]?.trim();
    return prompt ? { type: 'new_chat', prompt } : { type: 'new_chat' };
  }
  const newChatEn = text.match(
    /^(?:please\s+)?(?:start\s+|open\s+|create\s+)?(?:a\s+)?new\s+(?:chat|conversation)(?:[\s,:]+(?:and\s+)?(?:ask|say)?\s*(.+))?$/iu,
  );
  if (newChatEn) {
    const prompt = newChatEn[1]?.trim();
    return prompt ? { type: 'new_chat', prompt } : { type: 'new_chat' };
  }

  // 9. List conversations.
  if (
    /(?:列出|有哪些|看看|顯示)(?:所有|全部|目前)?(?:正在執行|進行中|執行中|工作中|回覆中)?(?:的)?對話|(?:list|show)\s+(?:all\s+|my\s+|running\s+|active\s+)?(?:chats|conversations)/iu.test(
      text,
    )
  ) {
    const running = /(?:正在執行|進行中|執行中|工作中|回覆中|running|active)/iu.test(text);
    return { type: 'list_conversations', filter: running ? 'running' : 'all' };
  }

  // 10. Interrupt and send (steer / barge-in).
  const interruptZh = text.match(/^(?:請)?(?:打斷並(?:說|送出|傳送|告訴團隊)|插話(?:說)?|先停下來(?:然後)?說)[，,：:\s]*(.+)$/u);
  if (interruptZh?.[1]?.trim()) {
    return { type: 'send_message', text: interruptZh[1].trim(), interrupt: true };
  }
  const interruptEn = text.match(/^(?:interrupt\s+and\s+(?:say|send|tell(?:\s+the\s+team)?)|steer)[,:\s]+(.+)$/iu);
  if (interruptEn?.[1]?.trim()) {
    return { type: 'send_message', text: interruptEn[1].trim(), interrupt: true };
  }

  // 11. Send message to current team.
  const sendZh = text.match(/^(?:請)?(?:跟團隊說|告訴團隊|傳給團隊|對團隊說|問團隊|送出訊息|送出|發送|傳送)[，,：:\s]*(.+)$/u);
  if (sendZh?.[1]?.trim()) {
    return { type: 'send_message', text: sendZh[1].trim(), interrupt: false };
  }
  const sendEn = text.match(/^(?:tell\s+the\s+team|ask\s+the\s+team|send(?:\s+message)?|say\s+to\s+(?:the\s+)?team)[,:\s]+(.+)$/iu);
  if (sendEn?.[1]?.trim()) {
    return { type: 'send_message', text: sendEn[1].trim(), interrupt: false };
  }

  // 12. Switch / open conversation by query.
  const switchZh = text.match(/^(?:請)?(?:打開|開啟|切換到|切到|前往|去|跳到)\s*(.+?)(?:那個|這個)?(?:的)?(?:對話|聊天)?$/u);
  if (switchZh?.[1]?.trim()) {
    const query = switchZh[1]
      .trim()
      .replace(/(?:那個|這個)$/u, '')
      .trim();
    if (query) return { type: 'switch_conversation', query };
  }
  const switchEn = text.match(/^(?:please\s+)?(?:open|switch\s+to|go\s+to)\s+(?:the\s+)?(.+?)(?:\s+(?:chat|conversation))?$/iu);
  if (switchEn?.[1]?.trim()) {
    return { type: 'switch_conversation', query: switchEn[1].trim() };
  }

  return { type: 'unknown', text };
}

/**
 * Single chokepoint that validates tool calls from either the server parser model or OpenAI Realtime.
 * Blocks destructive/outbox/always-allow actions regardless of what a model proposes.
 */
export function validateVoiceToolCall(name: string, rawArgs: unknown): VoiceCommand {
  const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? (rawArgs as Record<string, unknown>) : {};
  const str = (k: string): string | undefined => (typeof args[k] === 'string' && args[k].trim() ? args[k].trim() : undefined);

  switch (name) {
    case 'delete_conversation':
      return { type: 'forbidden', action: 'delete_conversation', target: str('conversationId') ?? str('query') };
    case 'answer_outbox':
    case 'send_outbox':
      return { type: 'forbidden', action: 'send_outbox', target: str('conversationId') ?? str('itemId') };
    case 'new_chat':
      return { type: 'new_chat', ...(str('prompt') ? { prompt: str('prompt') } : {}) };
    case 'list_conversations': {
      const f = str('filter');
      const filter = f === 'waiting' || f === 'running' || f === 'all' ? f : 'all';
      return { type: 'list_conversations', filter };
    }
    case 'switch_conversation': {
      const query = str('query') ?? str('title');
      return query ? { type: 'switch_conversation', query } : { type: 'unknown', text: '' };
    }
    case 'send_message': {
      const text = str('text') ?? str('message');
      return text ? { type: 'send_message', text, interrupt: args.interrupt === true } : { type: 'unknown', text: '' };
    }
    case 'stop_conversation':
      return { type: 'stop_conversation', ...(str('query') ? { query: str('query') } : {}) };
    case 'list_waiting':
      return { type: 'list_waiting' };
    case 'read_latest_reply':
      return { type: 'read_latest_reply', ...(str('query') ? { query: str('query') } : {}) };
    case 'open_decision': {
      const idx = typeof args.index === 'number' && Number.isInteger(args.index) && args.index >= 0 ? args.index : undefined;
      return {
        type: 'open_decision',
        ...(str('query') ? { query: str('query') } : {}),
        ...(idx !== undefined ? { index: idx } : {}),
      };
    }
    case 'approve_once': {
      // Never permit persistent allow rules through voice, even if a model attempts to pass `always: true`.
      if (args.always === true) return { type: 'forbidden', action: 'approve_always' };
      return {
        type: 'approve_once',
        allow: args.allow !== false,
        ...(str('conversationId') ? { conversationId: str('conversationId') } : {}),
        ...(str('approvalId') ? { approvalId: str('approvalId') } : {}),
        ...(str('note') ? { note: str('note') } : {}),
      };
    }
    case 'confirm_team':
      return { type: 'confirm_team', accept: args.accept !== false };
    case 'host_list_windows':
      return { type: 'host_list_windows' };
    case 'host_see_screen':
      return { type: 'host_see_screen', ...(str('targetApp') ? { targetApp: str('targetApp') } : {}) };
    case 'host_click': {
      const elementId =
        typeof args.elementId === 'number' && Number.isInteger(args.elementId) && args.elementId >= 1 ? args.elementId : undefined;
      const x = typeof args.x === 'number' && Number.isFinite(args.x) ? args.x : undefined;
      const y = typeof args.y === 'number' && Number.isFinite(args.y) ? args.y : undefined;
      const target = str('target');
      if (elementId === undefined && !target && (x === undefined || y === undefined)) return { type: 'unknown', text: '' };
      return {
        type: 'host_click',
        ...(target ? { target } : {}),
        ...(elementId !== undefined ? { elementId } : {}),
        ...(x !== undefined && y !== undefined ? { x, y } : {}),
        ...(args.double === true ? { double: true } : {}),
        ...(args.button === 'right' ? { button: 'right' } : {}),
      };
    }
    case 'host_type': {
      const text = str('text');
      if (!text) return { type: 'unknown', text: '' };
      const elementId =
        typeof args.elementId === 'number' && Number.isInteger(args.elementId) && args.elementId >= 1 ? args.elementId : undefined;
      return {
        type: 'host_type',
        text,
        ...(str('target') ? { target: str('target') } : {}),
        ...(elementId !== undefined ? { elementId } : {}),
        ...(args.submit === true ? { submit: true } : {}),
      };
    }
    case 'host_hotkey': {
      const keys = str('keys');
      return keys ? { type: 'host_hotkey', keys } : { type: 'unknown', text: '' };
    }
    case 'host_scroll': {
      const dir = str('direction') === 'up' ? 'up' : 'down';
      const amount =
        typeof args.amount === 'number' && Number.isFinite(args.amount) ? Math.max(80, Math.min(1800, Math.round(args.amount))) : 420;
      return { type: 'host_scroll', direction: dir, amount };
    }
    case 'host_emergency_stop':
      return { type: 'host_emergency_stop' };
    case 'forbidden': {
      const a = str('action') as VoiceForbiddenAction | undefined;
      if (a === 'delete_conversation' || a === 'send_outbox' || a === 'approve_always') {
        return { type: 'forbidden', action: a };
      }
      return { type: 'unknown', text: str('text') ?? '' };
    }
    default:
      return { type: 'unknown', text: str('text') ?? '' };
  }
}

/**
 * Whether a voice command bound to the active conversation has gone stale because the user
 * switched routes/conversations or pressed Stop while recording/transcribing.
 */
export function isVoiceContextStale(captured: VoiceContextSnapshot, current: VoiceContextSnapshot): boolean {
  if (captured.routeVersion !== current.routeVersion) return true;
  if (captured.conversationId !== current.conversationId) return true;
  if (current.stopCount > captured.stopCount) return true;
  return false;
}

/**
 * Single safety gate for hands-free voice approval:
 * - Always forces `always: false` (never persists an allow rule)
 * - Rejects stale context (user switched chat or pressed Stop)
 * - Rejects ambiguous multi-approval states unless an explicit `approvalId` matches one candidate
 */
export function voiceApprovalGuard(opts: {
  captured: VoiceContextSnapshot;
  current: VoiceContextSnapshot;
  candidates: PendingVoiceApproval[];
  approvalId?: string;
  requestedAlways?: boolean;
}): VoiceApprovalCheck {
  if (opts.requestedAlways) return { ok: false, reason: 'always_forbidden' };
  if (isVoiceContextStale(opts.captured, opts.current)) return { ok: false, reason: 'stale' };
  if (opts.candidates.length === 0) return { ok: false, reason: 'none' };
  if (opts.approvalId) {
    const found = opts.candidates.find((c) => c.approvalId === opts.approvalId);
    if (found) return { ok: true, target: found, always: false };
    return { ok: false, reason: 'none' };
  }
  if (opts.candidates.length > 1) {
    return { ok: false, reason: 'ambiguous', candidates: opts.candidates };
  }
  return { ok: true, target: opts.candidates[0]!, always: false };
}

/** Extract pending approvals from a conversation (matching `waitingDecisions` rules). */
export function extractPendingApprovals(conv: Conversation): PendingVoiceApproval[] {
  const out: PendingVoiceApproval[] = [];
  for (const m of conv.messages) {
    if (m.status !== 'streaming') continue;
    for (const p of m.parts) {
      if (p.type !== 'approval' || p.status !== 'pending' || p.review?.status === 'reviewing') continue;
      const title = p.tool ?? p.kind;
      const detail = p.detail ?? p.reason ?? title;
      out.push({
        conversationId: conv.id,
        conversationTitle: conv.title,
        approvalId: p.id,
        agentName: m.agentName ?? 'agent',
        title,
        detail,
        flagged: p.review?.status === 'flagged',
      });
    }
  }
  return out;
}

/** Extract every pending decision card in a conversation for spoken status reporting. */
export function extractPendingItems(conv: Conversation): PendingVoiceItem[] {
  const items: PendingVoiceItem[] = [];
  for (const m of conv.messages) {
    if (m.plan?.status === 'ready' && m.plan.awaitingConfirmation && !m.plan.confirmedAt && !m.plan.declinedAt) {
      items.push({
        kind: 'plan',
        conversationId: conv.id,
        conversationTitle: conv.title,
        anchor: `msg-${m.id}`,
        agentName: m.agentName ?? 'Lead',
        summary: m.plan.name ?? m.plan.reason ?? m.plan.description ?? 'Team design',
        messageId: m.id,
      });
    }
    for (const p of m.parts) {
      if (m.status === 'streaming' && p.type === 'approval' && p.status === 'pending' && p.review?.status !== 'reviewing') {
        items.push({
          kind: 'approval',
          conversationId: conv.id,
          conversationTitle: conv.title,
          anchor: `approval-${p.id}`,
          agentName: m.agentName ?? 'agent',
          summary: p.detail ?? p.reason ?? p.tool ?? p.kind,
          approvalId: p.id,
          messageId: m.id,
        });
      } else if (m.status === 'streaming' && p.type === 'handover' && p.status === 'pending') {
        items.push({
          kind: 'handover',
          conversationId: conv.id,
          conversationTitle: conv.title,
          anchor: `handover-${p.id}`,
          agentName: m.agentName ?? 'agent',
          summary: p.reason,
          messageId: m.id,
        });
      } else if (p.type === 'outbox' && p.status === 'pending') {
        items.push({
          kind: 'outbox',
          conversationId: conv.id,
          conversationTitle: conv.title,
          anchor: `outbox-${p.id}`,
          agentName: m.agentName ?? 'agent',
          summary: p.title || p.tool,
          messageId: m.id,
        });
      }
    }
    if (m.asked && conv.pause && m.author.kind === 'agent' && conv.pause.askers.includes(m.author.agentId)) {
      const text = m.parts
        .filter((p): p is Extract<typeof p, { type: 'text' }> => p.type === 'text')
        .map((p) => p.text)
        .join(' ')
        .trim();
      items.push({
        kind: 'question',
        conversationId: conv.id,
        conversationTitle: conv.title,
        anchor: `msg-${m.id}`,
        agentName: m.agentName ?? 'agent',
        summary: stripMarkdownForSpeech(text, 120) || 'Question',
        messageId: m.id,
      });
    }
  }
  return items;
}

/** Strip Markdown syntax into clean, natural text suitable for TTS readout. */
export function stripMarkdownForSpeech(markdown: string, maxChars = 420): string {
  let s = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^[>-]+\s+/gm, '')
    .replace(/[*_~]/g, '')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length <= maxChars) return s;
  const cut = s.slice(0, maxChars);
  const boundary = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('. '), cut.lastIndexOf('！'), cut.lastIndexOf('？'));
  if (boundary > maxChars * 0.5) return cut.slice(0, boundary + 1).trim();
  return `${cut.trim()}…`;
}

/** Extract the latest completed lead review summary or latest team reply for spoken playback. */
export function extractLatestReplyForSpeech(
  conv: Conversation,
  maxChars = 420,
): { agentName: string; text: string; isReview: boolean } | null {
  const sinceUser = conv.messages.findLastIndex((m) => m.author.kind === 'user');
  const slice = sinceUser >= 0 ? conv.messages.slice(sinceUser + 1) : conv.messages;

  // Prefer a completed lead review summary for the current round.
  for (let i = slice.length - 1; i >= 0; i--) {
    const m = slice[i]!;
    if (m.review?.status === 'ready' && m.review.summary?.trim()) {
      return {
        agentName: m.agentName ?? 'Lead',
        text: stripMarkdownForSpeech(m.review.summary, maxChars),
        isReview: true,
      };
    }
  }

  // Otherwise read the latest agent reply with text content.
  const latest = (list: ChatMessage[]) => {
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i]!;
      if (m.author.kind !== 'agent') continue;
      const body = m.parts
        .filter((p): p is Extract<typeof p, { type: 'text' }> => p.type === 'text')
        .map((p) => p.text)
        .join('\n')
        .trim();
      if (!body) continue;
      return {
        agentName: m.agentName ?? 'agent',
        text: stripMarkdownForSpeech(body, maxChars),
        isReview: false,
      };
    }
    return null;
  };
  return latest(slice) ?? latest(conv.messages);
}

/** OpenAI Realtime function tool definitions aligned with `validateVoiceToolCall`. */
export const VOICE_REALTIME_TOOLS = [
  {
    type: 'function',
    name: 'new_chat',
    description: 'Open a new Harness Relay chat, optionally sending an initial prompt to the team right away.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Optional first question or task to send immediately in the new chat.' },
      },
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'list_conversations',
    description: 'List recent Harness Relay conversations, optionally filtered to running or waiting ones.',
    parameters: {
      type: 'object',
      properties: {
        filter: { type: 'string', enum: ['all', 'waiting', 'running'] },
      },
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'switch_conversation',
    description: 'Find and switch to a Harness Relay conversation by title or keyword.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Title or keyword of the conversation to open.' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'send_message',
    description:
      'Send a message to the team in the currently open conversation. Set interrupt=true only if the user explicitly asks to interrupt the running team.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Message text to send to the team.' },
        interrupt: { type: 'boolean', description: 'True only when interrupting an active run.' },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'stop_conversation',
    description: 'Stop the currently running conversation (or a specific named conversation).',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional conversation title to stop instead of the active one.' },
      },
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'list_waiting',
    description:
      'List everything currently waiting for the user across all conversations (approvals, outbox items, team confirmations, questions).',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'read_latest_reply',
    description: 'Fetch a concise summary of the latest team reply or lead review in the current or specified conversation.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional conversation title to read instead of the current one.' },
      },
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'open_decision',
    description: 'Navigate to and focus a pending decision card (approval, outbox, question, or team plan).',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional conversation title.' },
        index: { type: 'integer', minimum: 0, description: 'Zero-based index if picking among multiple waiting items.' },
      },
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'approve_once',
    description:
      'Allow once or deny a pending permission approval card hands-free. NEVER supports permanent/always allow, NEVER deletes conversations, and NEVER sends outbox items.',
    parameters: {
      type: 'object',
      properties: {
        allow: { type: 'boolean', description: 'True to allow once, false to deny.' },
        conversationId: { type: 'string', description: 'Optional conversation ID when disambiguating.' },
        approvalId: { type: 'string', description: 'Optional specific approval ID when multiple approvals are pending.' },
        note: { type: 'string', description: 'Optional brief note to include with the decision.' },
      },
      required: ['allow'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'confirm_team',
    description: 'Accept or decline a pending team design in the active conversation.',
    parameters: {
      type: 'object',
      properties: {
        accept: { type: 'boolean', description: 'True to accept the designed team, false to decline.' },
      },
      required: ['accept'],
      additionalProperties: false,
    },
  },
] as const;

/**
 * Additional OpenAI Realtime tools exposed ONLY when Settings → Advanced → Labs →
 * Host Desktop Co-pilot is enabled (`observe` or `assist`).
 */
export const HOST_COPILOT_REALTIME_TOOLS = [
  {
    type: 'function',
    name: 'host_list_windows',
    description: 'List visible desktop windows on the user’s computer and show which window is currently authorized for Host Co-pilot.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    type: 'function',
    name: 'host_see_screen',
    description:
      'Inspect the authorized native desktop window right now: returns its live Accessibility UI elements (numbered [1], [2], ...) and captures a fresh window screenshot.',
    parameters: {
      type: 'object',
      properties: {
        targetApp: { type: 'string', description: 'Optional app name to lock onto if no target window is selected yet.' },
      },
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'host_click',
    description:
      'Click (or in Observe mode, visually highlight without clicking) a UI element inside the authorized desktop window. Prefer elementId from host_see_screen, or describe the visual target for AX / open-source vision grounding.',
    parameters: {
      type: 'object',
      properties: {
        elementId: { type: 'integer', minimum: 1, description: 'Element number [n] from host_see_screen.' },
        target: { type: 'string', description: 'Short visual/label description of the button or target (e.g. "Export button").' },
        double: { type: 'boolean', description: 'True for double-click.' },
        button: { type: 'string', enum: ['left', 'right'] },
      },
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'host_type',
    description:
      'Type text into the focused field (or specified elementId/target) inside the authorized desktop window. Never types passwords or secrets.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Plain text to type.' },
        elementId: { type: 'integer', minimum: 1, description: 'Optional element number [n] to click before typing.' },
        target: { type: 'string', description: 'Optional visual/label description of the input field to click before typing.' },
        submit: { type: 'boolean', description: 'Press Enter after typing.' },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'host_hotkey',
    description: 'Send a safe keyboard shortcut to the authorized desktop window (e.g. "cmd+k", "cmd+f", "enter", "escape", "tab").',
    parameters: {
      type: 'object',
      properties: {
        keys: { type: 'string', description: 'Shortcut joined with + (never cmd+q or destructive OS shortcuts).' },
      },
      required: ['keys'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'host_scroll',
    description: 'Scroll up or down inside the authorized desktop window.',
    parameters: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['up', 'down'] },
        amount: { type: 'integer', minimum: 80, maximum: 1800 },
      },
      required: ['direction'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'host_emergency_stop',
    description: 'Immediately halt all Host Desktop Co-pilot actions and clear the desktop overlay.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
] as const;

/** System instructions given to OpenAI Realtime for controlling Harness Relay safely. */
export function realtimeSessionInstructions(lang: Lang, hostCopilotMode: HostCopilotMode = 'off'): string {
  const languageNote =
    lang === 'zh-TW'
      ? 'Respond concisely in Traditional Chinese (繁體中文) unless the user speaks English.'
      : 'Respond concisely in English unless the user speaks Chinese.';
  const hostNote =
    hostCopilotMode === 'off'
      ? []
      : [
          `Labs Host Desktop Co-pilot is ACTIVE in "${hostCopilotMode}" mode:`,
          '- Always call host_see_screen first before clicking or typing so you know the numbered UI elements ([1], [2], ...) and live window state.',
          hostCopilotMode === 'observe'
            ? '- In "observe" mode you are READ-ONLY: calling host_click only highlights the element on screen without clicking; guide the user verbally.'
            : '- In "assist" mode you may click, type, scroll, or send safe hotkeys strictly inside the user-authorized window. Never enter passwords or secrets; delegate complex local file/code work to Harness Relay agents via send_message.',
          '- If the user says stop / emergency stop, call host_emergency_stop immediately.',
        ];
  return [
    'You are the voice controller for Harness Relay, a local multi-agent task assistant.',
    languageNote,
    'Use the provided tools to inspect or control Harness Relay on the user’s behalf. Keep spoken replies brief (1-2 sentences) and confirm what actually happened from the tool output.',
    'Safety rules you must never violate:',
    '1. Never delete conversations or send external outbox items by voice. If asked, explain that deleting conversations or sending external messages requires clicking on screen, and offer to open the card.',
    '2. Permission approvals via approve_once are strictly single-use (allow once or deny). Never grant permanent/always allow rules by voice.',
    '3. If multiple pending approvals or matching conversations exist, read their names briefly and ask the user which one they mean.',
    '4. Interrupting your own speech does not stop a running agent team unless the user explicitly asks to stop the conversation.',
    ...hostNote,
  ].join('\n');
}

/** Validate a shortcut value against the supported allowlist. */
export function isVoiceShortcut(v: unknown): v is VoiceShortcut {
  return typeof v === 'string' && (VOICE_SHORTCUTS as readonly string[]).includes(v);
}

/** Match a DOM KeyboardEvent-like object against a configured `VoiceShortcut`. */
export function matchesVoiceShortcut(
  e: {
    code?: string;
    key?: string;
    altKey?: boolean;
    ctrlKey?: boolean;
    shiftKey?: boolean;
    metaKey?: boolean;
    isComposing?: boolean;
    keyCode?: number;
  },
  shortcut: VoiceShortcut,
): boolean {
  if (shortcut === 'off' || e.isComposing || e.keyCode === 229) return false;
  const isSpace = e.code === 'Space' || e.key === ' ';
  if (!isSpace || e.metaKey) return false;
  if (shortcut === 'Alt+Space') return Boolean(e.altKey && !e.ctrlKey && !e.shiftKey);
  if (shortcut === 'Control+Space') return Boolean(e.ctrlKey && !e.altKey && !e.shiftKey);
  if (shortcut === 'Control+Shift+Space') return Boolean(e.ctrlKey && e.shiftKey && !e.altKey);
  return false;
}
