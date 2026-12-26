// Unified voice command executor shared by both Command mode (STT + parser) and Realtime WebRTC mode.
// Pure and DOM-free: all API calls and UI navigation go through injected `VoiceExecutorHost` so it is
// thoroughly testable offline and enforces identical safety boundaries everywhere.

import {
  cwdsOf,
  type ApprovalAnswer,
  type Conversation,
  type ConversationSettings,
  type ConversationSummary,
  type HostCopilotAction,
  type HostCopilotActionResult,
  type HostCopilotObservation,
  type HostCopilotWindow,
  type Lang,
  type SearchResult,
  type SettingsView,
  type VoiceCommand,
} from '../shared/types';
import {
  extractLatestReplyForSpeech,
  extractPendingApprovals,
  extractPendingItems,
  isVoiceContextStale,
  voiceApprovalGuard,
  type PendingVoiceApproval,
  type PendingVoiceItem,
  type VoiceContextSnapshot,
} from '../shared/voiceControl';
import { autoTeam } from './autoTeam';
import { lastAutoConfirm } from './autoConfirm';
import type { Route } from './route';

/** Clickable disambiguation or follow-up choice shown in the voice control bar. */
export interface VoiceChoice {
  id: string;
  label: string;
  detail?: string;
  action:
    | { kind: 'open_chat'; conversationId: string; anchor?: string }
    | { kind: 'approve_once'; conversationId: string; approvalId: string; allow: boolean }
    | { kind: 'send_text'; text: string; interrupt?: boolean };
}

/** Structured outcome returned to both the UI bar (and TTS) and OpenAI Realtime tool responses. */
export interface VoiceExecutionResult {
  ok: boolean;
  /** Short sentence suitable for spoken playback. */
  spoken: string;
  /** Optional longer detail shown in the voice bar. */
  detail?: string;
  /** Disambiguation choices or follow-up quick buttons. */
  choices?: VoiceChoice[];
  /** Machine-readable payload returned to Realtime models as `function_call_output`. */
  data?: Record<string, unknown>;
}

/** Minimal surface the executor needs from Harness Relay's API + App state. */
export interface VoiceExecutorHost {
  lang: Lang;
  getConversations: () => ConversationSummary[];
  getContext: () => VoiceContextSnapshot;
  navigate: (route: Route) => void;
  focusAnchor: (anchor: string) => void;
  refreshConversations: () => void | Promise<unknown>;
  api: {
    getSettings: () => Promise<SettingsView>;
    createConversation: (b: { firstMessage?: string; agents: []; settings: ConversationSettings }) => Promise<Conversation>;
    getConversation: (id: string) => Promise<Conversation>;
    search: (q: string) => Promise<SearchResult[]>;
    send: (
      id: string,
      text: string,
      attachments?: [],
      interrupt?: boolean,
      followUp?: string,
      skills?: undefined,
      since?: number,
    ) => Promise<{ ok: true; queued: boolean }>;
    stop: (id: string) => Promise<{ ok: true }>;
    answerApproval: (id: string, approvalId: string, answer: ApprovalAnswer) => Promise<{ ok: true }>;
    confirmPlan: (id: string, messageId: string) => Promise<{ ok: true }>;
    declinePlan: (id: string, messageId: string) => Promise<{ ok: true }>;
    hostCopilotWindows?: () => Promise<{ windows: HostCopilotWindow[] }>;
    hostCopilotObserve?: (opts?: { targetApp?: string; includeScreenshot?: boolean }) => Promise<HostCopilotObservation>;
    hostCopilotAct?: (action: HostCopilotAction) => Promise<HostCopilotActionResult>;
    hostCopilotEmergencyStop?: (reason?: string) => Promise<{ ok: true; emergencyStopped: boolean }>;
  };
}

/** Find conversations matching `query` by title (case-insensitive substring), falling back to server search. */
async function findMatchingConversations(host: VoiceExecutorHost, query: string): Promise<ConversationSummary[]> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const list = host.getConversations();
  const exact = list.filter((c) => c.title.toLowerCase() === q);
  if (exact.length) return exact;
  const sub = list.filter((c) => c.title.toLowerCase().includes(q));
  if (sub.length) return sub;
  try {
    const results = await host.api.search(query);
    const ids = new Set(results.map((r) => r.id));
    const matched = list.filter((c) => ids.has(c.id));
    if (matched.length) return matched;
    return results.map((r) => ({
      id: r.id,
      title: r.title,
      agents: [],
      running: false,
      waiting: false,
      confirmTeam: false,
      asking: false,
      updatedAt: r.updatedAt,
      createdAt: r.updatedAt,
    }));
  } catch {
    return [];
  }
}

/** Collect all pending decision items across conversations currently needing the user. */
async function collectWaitingItems(host: VoiceExecutorHost): Promise<PendingVoiceItem[]> {
  const waitingConvs = host.getConversations().filter((c) => c.waiting || c.confirmTeam || c.asking || c.handedBack);
  const loaded = await Promise.allSettled(waitingConvs.slice(0, 12).map((c) => host.api.getConversation(c.id)));
  const items: PendingVoiceItem[] = [];
  for (const r of loaded) {
    if (r.status === 'fulfilled') items.push(...extractPendingItems(r.value));
  }
  return items;
}

/** Collect pending approvals from the active conversation (or across all waiting conversations when none is open). */
async function collectApprovalCandidates(host: VoiceExecutorHost, conversationId?: string): Promise<PendingVoiceApproval[]> {
  const targetId = conversationId ?? host.getContext().conversationId;
  if (targetId) {
    try {
      const conv = await host.api.getConversation(targetId);
      const local = extractPendingApprovals(conv);
      if (local.length > 0 || conversationId) return local;
    } catch {
      return [];
    }
  }
  // If no approval is pending in the active conversation, check all waiting conversations.
  const waitingConvs = host.getConversations().filter((c) => c.waiting);
  const loaded = await Promise.allSettled(waitingConvs.slice(0, 10).map((c) => host.api.getConversation(c.id)));
  const out: PendingVoiceApproval[] = [];
  for (const r of loaded) {
    if (r.status === 'fulfilled') out.push(...extractPendingApprovals(r.value));
  }
  return out;
}

function itemKindLabel(kind: PendingVoiceItem['kind'], lang: Lang): string {
  if (lang === 'zh-TW') {
    if (kind === 'approval') return '權限核准';
    if (kind === 'outbox') return '待確認寄件';
    if (kind === 'plan') return '團隊設計確認';
    if (kind === 'handover') return '接手瀏覽器';
    return '提問';
  }
  if (kind === 'approval') return 'approval';
  if (kind === 'outbox') return 'outbox send';
  if (kind === 'plan') return 'team confirmation';
  if (kind === 'handover') return 'browser hand-over';
  return 'question';
}

/**
 * Execute a validated `VoiceCommand` against Harness Relay with strict stale-context and safety guards.
 */
export async function executeVoiceCommand(
  command: VoiceCommand,
  captured: VoiceContextSnapshot,
  host: VoiceExecutorHost,
): Promise<VoiceExecutionResult> {
  const zh = host.lang === 'zh-TW';
  const current = host.getContext();

  const staleResult = (): VoiceExecutionResult => ({
    ok: false,
    spoken: zh
      ? '因為你已切換對話或按下停止，剛才的語音指令已作廢。'
      : 'Ignored that voice command because you switched chats or pressed Stop.',
    data: { stale: true },
  });

  switch (command.type) {
    case 'forbidden': {
      if (command.action === 'delete_conversation') {
        return {
          ok: false,
          spoken: zh
            ? '為了安全，刪除對話不能只用語音執行，請在側邊欄手動確認刪除。'
            : 'Deleting a conversation requires clicking on screen for safety.',
          data: { forbidden: 'delete_conversation' },
        };
      }
      if (command.action === 'approve_always') {
        return {
          ok: false,
          spoken: zh
            ? '語音只能單次允許權限，不能設定一律允許。你可以說「允許這次」，或在畫面上點擊一律允許。'
            : 'Voice can only allow once, not grant permanent rules. Say "allow once" or click Always allow on screen.',
          data: { forbidden: 'approve_always' },
        };
      }
      // send_outbox: navigate to the pending outbox card if one exists so the user can review and click.
      const items = await collectWaitingItems(host);
      const outbox = items.find((i) => i.kind === 'outbox');
      if (outbox) {
        host.navigate({ page: 'chat', id: outbox.conversationId });
        host.focusAnchor(outbox.anchor);
      }
      return {
        ok: false,
        spoken: zh
          ? outbox
            ? `對外寄送需要你在畫面上點擊確認，已帶你到「${outbox.conversationTitle}」的寄件卡片。`
            : '對外寄送需要你在畫面上點擊確認，不能只用語音送出。'
          : outbox
            ? `Sending external messages requires clicking on screen. Opened the outbox card in "${outbox.conversationTitle}".`
            : 'Sending external messages requires clicking on screen and cannot be confirmed by voice.',
        data: { forbidden: 'send_outbox', ...(outbox ? { conversationId: outbox.conversationId } : {}) },
      };
    }

    case 'new_chat': {
      if (!command.prompt) {
        host.navigate({ page: 'new' });
        return {
          ok: true,
          spoken: zh ? '已開啟新對話頁面。' : 'Opened a new chat.',
          data: { page: 'new' },
        };
      }
      const settings = await host.api.getSettings();
      const team = autoTeam(
        cwdsOf({ cwd: settings.defaultCwd, extraCwds: settings.defaultExtraCwds }),
        lastAutoConfirm(),
        settings.checksDefault,
        settings.defaultEditRefused,
      );
      const conv = await host.api.createConversation({
        firstMessage: command.prompt,
        agents: [],
        settings: team.settings,
      });
      await host.refreshConversations();
      host.navigate({ page: 'chat', id: conv.id });
      return {
        ok: true,
        spoken: zh ? '已開啟新對話並送出你的問題。' : 'Started a new chat and sent your question.',
        detail: command.prompt,
        data: { conversationId: conv.id, title: conv.title },
      };
    }

    case 'list_conversations': {
      const all = host.getConversations();
      const filtered =
        command.filter === 'running'
          ? all.filter((c) => c.running)
          : command.filter === 'waiting'
            ? all.filter((c) => c.waiting || c.confirmTeam || c.asking)
            : all;
      if (filtered.length === 0) {
        const spoken =
          command.filter === 'running'
            ? zh
              ? '目前沒有正在執行中的對話。'
              : 'No conversations are running right now.'
            : command.filter === 'waiting'
              ? zh
                ? '目前沒有在等你的對話。'
                : 'No conversations are waiting for you.'
              : zh
                ? '目前還沒有任何對話。'
                : 'There are no conversations yet.';
        return { ok: true, spoken, data: { count: 0, conversations: [] } };
      }
      const top = filtered.slice(0, 5);
      const names = top.map((c) => c.title).join(zh ? '、' : ', ');
      const spoken = zh
        ? `共有 ${filtered.length} 個對話，最近的包括：${names}。`
        : `Found ${filtered.length} conversation${filtered.length === 1 ? '' : 's'}, including: ${names}.`;
      return {
        ok: true,
        spoken,
        choices: top.map((c) => ({
          id: c.id,
          label: c.title,
          detail: c.running ? (zh ? '工作中' : 'Working') : c.waiting ? (zh ? '需要你決定' : 'Needs decision') : undefined,
          action: { kind: 'open_chat', conversationId: c.id },
        })),
        data: {
          count: filtered.length,
          conversations: top.map((c) => ({ id: c.id, title: c.title, running: c.running, waiting: c.waiting })),
        },
      };
    }

    case 'switch_conversation': {
      const matches = await findMatchingConversations(host, command.query);
      if (matches.length === 0) {
        return {
          ok: false,
          spoken: zh ? `找不到包含「${command.query}」的對話。` : `Could not find a conversation matching "${command.query}".`,
          data: { matches: [] },
        };
      }
      if (matches.length === 1) {
        const hit = matches[0]!;
        host.navigate({ page: 'chat', id: hit.id });
        return {
          ok: true,
          spoken: zh ? `已切換到「${hit.title}」。` : `Switched to "${hit.title}".`,
          data: { conversationId: hit.id, title: hit.title },
        };
      }
      const top = matches.slice(0, 5);
      return {
        ok: true,
        spoken: zh
          ? `找到 ${matches.length} 個相符的對話，請選擇要打開哪一個：${top.map((c) => c.title).join('、')}。`
          : `Found ${matches.length} matching conversations: ${top.map((c) => c.title).join(', ')}. Which one should I open?`,
        choices: top.map((c) => ({
          id: c.id,
          label: c.title,
          action: { kind: 'open_chat', conversationId: c.id },
        })),
        data: { ambiguous: true, matches: top.map((c) => ({ id: c.id, title: c.title })) },
      };
    }

    case 'stop_conversation': {
      let targetId = captured.conversationId;
      let targetTitle: string | undefined;
      if (command.query) {
        const matches = await findMatchingConversations(host, command.query);
        if (matches.length === 0) {
          return {
            ok: false,
            spoken: zh ? `找不到要停止的對話「${command.query}」。` : `Could not find "${command.query}" to stop.`,
            data: { stopped: false },
          };
        }
        if (matches.length > 1) {
          const top = matches.slice(0, 5);
          return {
            ok: false,
            spoken: zh
              ? `找到多個符合「${command.query}」的對話，請先切換到要停止的對話。`
              : `Multiple conversations match "${command.query}". Switch to the one you want to stop first.`,
            choices: top.map((c) => ({ id: c.id, label: c.title, action: { kind: 'open_chat', conversationId: c.id } })),
            data: { ambiguous: true, matches: top.map((c) => ({ id: c.id, title: c.title })) },
          };
        }
        targetId = matches[0]!.id;
        targetTitle = matches[0]!.title;
      } else {
        if (isVoiceContextStale(captured, current)) return staleResult();
        targetTitle = host.getConversations().find((c) => c.id === targetId)?.title;
      }
      if (!targetId) {
        return {
          ok: false,
          spoken: zh ? '目前沒有開啟任何對話可以停止。' : 'No conversation is open to stop.',
          data: { stopped: false },
        };
      }
      await host.api.stop(targetId);
      await host.refreshConversations();
      return {
        ok: true,
        spoken: zh
          ? targetTitle
            ? `已停止「${targetTitle}」的任務。`
            : '已停止目前對話的任務。'
          : targetTitle
            ? `Stopped "${targetTitle}".`
            : 'Stopped the current conversation.',
        data: { stopped: true, conversationId: targetId },
      };
    }

    case 'send_message': {
      if (isVoiceContextStale(captured, current)) return staleResult();
      const convId = captured.conversationId;
      if (!convId) {
        return {
          ok: false,
          spoken: zh
            ? '請先打開一個對話，或說「開新對話問…」來送出訊息。'
            : 'Open a conversation first, or say "new chat" with your question.',
          data: { sent: false },
        };
      }
      const res = await host.api.send(convId, command.text, [], Boolean(command.interrupt), undefined, undefined, captured.stopCount);
      await host.refreshConversations();
      const spoken = command.interrupt
        ? zh
          ? '已打斷團隊並送出你的訊息。'
          : 'Interrupted the team and sent your message.'
        : res.queued
          ? zh
            ? '已將你的訊息加入佇列，團隊完成這一步就會處理。'
            : 'Queued your message for the team.'
          : zh
            ? '已送出給團隊。'
            : 'Sent to the team.';
      return {
        ok: true,
        spoken,
        detail: command.text,
        data: { sent: true, queued: res.queued, interrupt: Boolean(command.interrupt), conversationId: convId },
      };
    }

    case 'list_waiting': {
      const items = await collectWaitingItems(host);
      if (items.length === 0) {
        return {
          ok: true,
          spoken: zh ? '目前沒有等待你決定的項目。' : 'Nothing is waiting for your decision right now.',
          data: { count: 0, items: [] },
        };
      }
      const top = items.slice(0, 5);
      const summaryLines = top.map((item, idx) =>
        zh
          ? `${idx + 1}. 「${item.conversationTitle}」的 ${item.agentName} 有${itemKindLabel(item.kind, 'zh-TW')}：${item.summary.slice(0, 60)}`
          : `${idx + 1}. "${item.conversationTitle}" (${item.agentName}, ${itemKindLabel(item.kind, 'en')}): ${item.summary.slice(0, 60)}`,
      );
      const spoken = zh
        ? `目前有 ${items.length} 件事等你決定。${summaryLines.join('；')}`
        : `You have ${items.length} item${items.length === 1 ? '' : 's'} waiting. ${summaryLines.join('. ')}`;
      return {
        ok: true,
        spoken,
        detail: summaryLines.join('\n'),
        choices: top.map((item) => ({
          id: `${item.conversationId}:${item.anchor}`,
          label: `${item.conversationTitle} · ${itemKindLabel(item.kind, host.lang)}`,
          detail: `${item.agentName}: ${item.summary.slice(0, 80)}`,
          action: { kind: 'open_chat', conversationId: item.conversationId, anchor: item.anchor },
        })),
        data: { count: items.length, items: top },
      };
    }

    case 'open_decision': {
      const items = await collectWaitingItems(host);
      if (items.length === 0) {
        return {
          ok: true,
          spoken: zh ? '目前沒有待決定的卡片。' : 'There are no pending decision cards right now.',
          data: { count: 0 },
        };
      }
      let target: PendingVoiceItem | undefined;
      if (command.index !== undefined && items[command.index]) {
        target = items[command.index];
      } else if (command.query) {
        const q = command.query.toLowerCase();
        target = items.find((i) => i.conversationTitle.toLowerCase().includes(q));
      } else if (current.conversationId) {
        target = items.find((i) => i.conversationId === current.conversationId);
      }
      target ??= items[0]!;
      host.navigate({ page: 'chat', id: target.conversationId });
      host.focusAnchor(target.anchor);
      return {
        ok: true,
        spoken: zh
          ? `已打開「${target.conversationTitle}」的${itemKindLabel(target.kind, 'zh-TW')}：${target.summary.slice(0, 80)}`
          : `Opened the ${itemKindLabel(target.kind, 'en')} in "${target.conversationTitle}": ${target.summary.slice(0, 80)}`,
        data: { opened: target },
      };
    }

    case 'read_latest_reply': {
      let targetId = current.conversationId;
      if (command.query) {
        const matches = await findMatchingConversations(host, command.query);
        if (matches.length === 0) {
          return {
            ok: false,
            spoken: zh ? `找不到「${command.query}」這個對話。` : `Could not find "${command.query}".`,
            data: { found: false },
          };
        }
        targetId = matches[0]!.id;
      }
      if (!targetId) {
        return {
          ok: false,
          spoken: zh ? '請先打開一個對話，我才能讀出最新回覆。' : 'Open a conversation first so I can read its latest reply.',
          data: { found: false },
        };
      }
      const conv = await host.api.getConversation(targetId);
      const reply = extractLatestReplyForSpeech(conv);
      if (!reply) {
        return {
          ok: true,
          spoken: zh ? `「${conv.title}」目前還沒有團隊回覆。` : `"${conv.title}" has no team replies yet.`,
          data: { found: false, conversationId: conv.id },
        };
      }
      const prefix = reply.isReview
        ? zh
          ? `首席成員的審閱摘要：`
          : `Lead review summary: `
        : zh
          ? `${reply.agentName} 的最新回覆：`
          : `Latest reply from ${reply.agentName}: `;
      return {
        ok: true,
        spoken: `${prefix}${reply.text}`,
        detail: reply.text,
        data: { found: true, conversationId: conv.id, agentName: reply.agentName, isReview: reply.isReview, text: reply.text },
      };
    }

    case 'approve_once': {
      const candidates = await collectApprovalCandidates(host, command.conversationId);
      const check = voiceApprovalGuard({
        captured,
        current,
        candidates,
        approvalId: command.approvalId,
      });
      if (!check.ok) {
        if (check.reason === 'stale') return staleResult();
        if (check.reason === 'none') {
          return {
            ok: false,
            spoken: zh ? '目前沒有等待核准的權限請求。' : 'There is no pending permission request to answer.',
            data: { approved: false, reason: 'none' },
          };
        }
        if (check.reason === 'ambiguous' && check.candidates) {
          const top = check.candidates.slice(0, 5);
          const listText = top
            .map((c, i) => `${i + 1}. ${c.conversationTitle} (${c.agentName}: ${c.detail.slice(0, 50)})`)
            .join(zh ? '；' : '; ');
          return {
            ok: false,
            spoken: zh
              ? `有多個待核准的權限請求，請指定要處理哪一個：${listText}`
              : `Multiple permission requests are waiting. Please specify which one: ${listText}`,
            choices: top.map((c) => ({
              id: `${c.conversationId}:${c.approvalId}`,
              label: `${command.allow ? (zh ? '單次允許' : 'Allow once') : zh ? '拒絕' : 'Deny'}: ${c.conversationTitle}`,
              detail: `${c.agentName} · ${c.detail.slice(0, 80)}`,
              action: { kind: 'approve_once', conversationId: c.conversationId, approvalId: c.approvalId, allow: command.allow },
            })),
            data: { ambiguous: true, candidates: top },
          };
        }
        return {
          ok: false,
          spoken: zh ? '無法透過語音完成這個核准請求。' : 'Could not complete that approval by voice.',
          data: { approved: false, reason: check.reason },
        };
      }
      // Strictly single-use: `always` is hardcoded to `false`.
      await host.api.answerApproval(check.target.conversationId, check.target.approvalId, {
        allow: command.allow,
        always: false,
        ...(command.note ? { note: command.note } : {}),
      });
      await host.refreshConversations();
      return {
        ok: true,
        spoken: command.allow
          ? zh
            ? `已單次允許「${check.target.conversationTitle}」中 ${check.target.agentName} 的請求。`
            : `Allowed once for ${check.target.agentName} in "${check.target.conversationTitle}".`
          : zh
            ? `已拒絕「${check.target.conversationTitle}」中 ${check.target.agentName} 的請求。`
            : `Denied the request from ${check.target.agentName} in "${check.target.conversationTitle}".`,
        detail: check.target.detail,
        data: {
          answered: true,
          allow: command.allow,
          always: false,
          conversationId: check.target.conversationId,
          approvalId: check.target.approvalId,
        },
      };
    }

    case 'confirm_team': {
      if (isVoiceContextStale(captured, current)) return staleResult();
      const convId = captured.conversationId;
      if (!convId) {
        return {
          ok: false,
          spoken: zh ? '目前沒有開啟中的對話可以確認團隊設計。' : 'No conversation is open to confirm a team design.',
          data: { confirmed: false },
        };
      }
      const conv = await host.api.getConversation(convId);
      const pendingPlan = [...conv.messages]
        .reverse()
        .find((m) => m.plan?.status === 'ready' && m.plan.awaitingConfirmation && !m.plan.confirmedAt && !m.plan.declinedAt);
      if (!pendingPlan) {
        return {
          ok: false,
          spoken: zh ? '這個對話目前沒有等待確認的團隊設計。' : 'There is no pending team design in this conversation.',
          data: { confirmed: false },
        };
      }
      if (command.accept) await host.api.confirmPlan(conv.id, pendingPlan.id);
      else await host.api.declinePlan(conv.id, pendingPlan.id);
      await host.refreshConversations();
      return {
        ok: true,
        spoken: command.accept
          ? zh
            ? '已接受團隊設計，團隊現在開始工作。'
            : 'Accepted the team design. The team is starting now.'
          : zh
            ? '已拒絕這份團隊設計。'
            : 'Declined the team design.',
        data: { confirmed: command.accept, conversationId: conv.id, messageId: pendingPlan.id },
      };
    }

    case 'host_emergency_stop': {
      if (!host.api.hostCopilotEmergencyStop) {
        return {
          ok: false,
          spoken: zh ? '本機桌面語音共駕目前無法使用。' : 'Host Desktop Co-pilot is unavailable.',
          data: { unavailable: true },
        };
      }
      await host.api.hostCopilotEmergencyStop('Voice emergency stop');
      return {
        ok: true,
        spoken: zh ? '已啟動本機桌面急停，所有桌面自動操作已鎖定。' : 'Emergency stop activated. All desktop actions are locked.',
        data: { emergencyStopped: true },
      };
    }

    case 'host_list_windows': {
      if (!host.api.hostCopilotWindows) {
        return {
          ok: false,
          spoken: zh ? '本機桌面語音共駕目前無法使用。' : 'Host Desktop Co-pilot is unavailable.',
          data: { unavailable: true },
        };
      }
      const { windows } = await host.api.hostCopilotWindows();
      const eligible = windows.filter((w) => !w.denied);
      if (eligible.length === 0) {
        return {
          ok: true,
          spoken: zh ? '目前沒有可授權共駕的桌面視窗。' : 'No eligible desktop windows are open right now.',
          data: { windows: [] },
        };
      }
      const top = eligible.slice(0, 6);
      const names = top.map((w) => (w.title ? `${w.appName}（${w.title.slice(0, 24)}）` : w.appName)).join(zh ? '、' : ', ');
      return {
        ok: true,
        spoken: zh
          ? `目前可共駕的桌面視窗有 ${eligible.length} 個，包括：${names}。`
          : `Found ${eligible.length} eligible windows, including: ${names}.`,
        data: {
          windows: top.map((w) => ({ id: w.id, appName: w.appName, title: w.title, frontmost: w.frontmost })),
        },
      };
    }

    case 'host_see_screen': {
      if (!host.api.hostCopilotObserve) {
        return {
          ok: false,
          spoken: zh ? '本機桌面語音共駕目前無法使用。' : 'Host Desktop Co-pilot is unavailable.',
          data: { unavailable: true },
        };
      }
      const obs = await host.api.hostCopilotObserve({
        ...(command.targetApp ? { targetApp: command.targetApp } : {}),
        includeScreenshot: true,
      });
      return {
        ok: true,
        spoken: zh
          ? `已觀察「${obs.window.appName}」視窗，偵測到 ${obs.elements.length} 個可互動元件。`
          : `Observed "${obs.window.appName}" with ${obs.elements.length} interactive UI elements.`,
        detail: obs.summary,
        data: {
          window: { id: obs.window.id, appName: obs.window.appName, title: obs.window.title, bounds: obs.window.bounds },
          elementCount: obs.elements.length,
          summary: obs.summary,
          screenshotDataUrl: obs.screenshotDataUrl,
        },
      };
    }

    case 'host_click': {
      if (!host.api.hostCopilotAct) {
        return {
          ok: false,
          spoken: zh ? '本機桌面語音共駕目前無法使用。' : 'Host Desktop Co-pilot is unavailable.',
          data: { unavailable: true },
        };
      }
      const res = await host.api.hostCopilotAct({
        kind: 'click',
        ...(command.elementId !== undefined ? { elementId: command.elementId } : {}),
        ...(command.target ? { target: command.target } : {}),
        ...(command.x !== undefined && command.y !== undefined ? { x: command.x, y: command.y } : {}),
        ...(command.double ? { double: true } : {}),
        ...(command.button ? { button: command.button } : {}),
      });
      return {
        ok: res.ok,
        spoken: res.summary,
        detail: `${res.source ?? 'direct'} · ${res.latencyMs} ms`,
        data: { ...res },
      };
    }

    case 'host_type': {
      if (!host.api.hostCopilotAct) {
        return {
          ok: false,
          spoken: zh ? '本機桌面語音共駕目前無法使用。' : 'Host Desktop Co-pilot is unavailable.',
          data: { unavailable: true },
        };
      }
      const res = await host.api.hostCopilotAct({
        kind: 'type',
        text: command.text,
        ...(command.elementId !== undefined ? { elementId: command.elementId } : {}),
        ...(command.target ? { target: command.target } : {}),
        ...(command.submit ? { submit: true } : {}),
      });
      return {
        ok: res.ok,
        spoken: res.summary,
        detail: `${res.source ?? 'direct'} · ${res.latencyMs} ms`,
        data: { ...res },
      };
    }

    case 'host_hotkey': {
      if (!host.api.hostCopilotAct) {
        return {
          ok: false,
          spoken: zh ? '本機桌面語音共駕目前無法使用。' : 'Host Desktop Co-pilot is unavailable.',
          data: { unavailable: true },
        };
      }
      const res = await host.api.hostCopilotAct({ kind: 'hotkey', keys: command.keys });
      return {
        ok: res.ok,
        spoken: res.summary,
        detail: `${res.latencyMs} ms`,
        data: { ...res },
      };
    }

    case 'host_scroll': {
      if (!host.api.hostCopilotAct) {
        return {
          ok: false,
          spoken: zh ? '本機桌面語音共駕目前無法使用。' : 'Host Desktop Co-pilot is unavailable.',
          data: { unavailable: true },
        };
      }
      const amount = command.amount ?? 420;
      const res = await host.api.hostCopilotAct({
        kind: 'scroll',
        deltaY: command.direction === 'up' ? amount : -amount,
      });
      return {
        ok: res.ok,
        spoken: res.summary,
        detail: `${res.latencyMs} ms`,
        data: { ...res },
      };
    }

    case 'unknown': {
      const convId = current.conversationId;
      if (!command.text) {
        return {
          ok: false,
          spoken: zh ? '沒有聽清楚指令，請再說一次。' : 'I did not catch that. Please try again.',
          data: { unknown: true },
        };
      }
      const choices: VoiceChoice[] = convId
        ? [
            {
              id: 'send-current',
              label: zh ? '送到目前對話' : 'Send to current chat',
              detail: command.text,
              action: { kind: 'send_text', text: command.text, interrupt: false },
            },
          ]
        : [];
      return {
        ok: false,
        spoken: convId
          ? zh
            ? `這不像系統指令。如果你要傳給目前團隊，請點「送到目前對話」，或加上「跟團隊說」。`
            : `That did not match a command. Click "Send to current chat" or start with "tell the team".`
          : zh
            ? `沒有辨識出對應的操作。你可以說「開新對話」、「有哪些事在等我」或「打開某個對話」。`
            : `No matching command. Try "new chat", "what's waiting", or "open a chat".`,
        detail: command.text,
        choices,
        data: { unknown: true, text: command.text },
      };
    }
  }
}
