import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { extractStreamingTextDelta } from '../../shared/speechScript';
import {
  WORKSPACE_ASK_LIMITS,
  isFolderAttachment,
  isInlineImage,
  providerLabel,
  type CoachingStageId,
  type ConversationGroup,
  type ConversationSummary,
  type WorkspaceAskMessage,
  type WorkspaceAskRoute,
  type WorkspaceAskRouteDraft,
  type WorkspaceAskStreamEvent,
  type WorkspaceAskThread,
} from '../../shared/types';
import { workspaceAskDraftAllowed, type WorkspaceAskDraftTarget } from '../../shared/workspaceAsk';
import { ApiError, api } from '../api';
import { sseMessages } from '../appPreview';
import { enterSends, isImeComposing, isTouchScreen } from '../chat';
import { useI18n, useT } from '../i18n';
import { revealItem, scrollToSection, settingsHref } from '../route';
import { formatSideFollowUpMeta, hasSideFollowUpMeta } from '../sideFollowUp';
import { ttsPlayer } from '../ttsPlayer';
import { useTtsSnapshot } from '../useTts';
import { formatBytes, providerColor } from '../util';
import { insertTranscript } from '../voice';
import { mergeWorkspaceAskThread, resolveWorkspaceRoute } from '../workspaceAsk';
import { CopyButton } from './CopyButton';
import { DialogClose } from './DialogShell';
import {
  ArrowUpRightIcon,
  BellIcon,
  BoardIcon,
  ClockIcon,
  CopyIcon,
  FolderIcon,
  FollowUpIcon,
  PaperclipIcon,
  PencilIcon,
  PlusIcon,
  RetryIcon,
  SettingsIcon,
  SparkleIcon,
  SpeakerIcon,
  StopSquareIcon,
} from './icons';
import { Loading } from './Loading';
import { LogoSpinner } from './Logo';
import { Markdown } from './Markdown';
import { MemberAvatarButton, MemberIdentity } from './MemberAvatar';
import { AttachmentPicker, AttachmentTray, readUploads, useMessageFiles, type PendingFile } from './MessageFiles';
import { PanelDivider } from './PanelDivider';
import { TtsPlaybackStrip } from './TtsPlaybackStrip';
import { useDialog } from './useDialog';
import { VoiceButton } from './VoiceInput';

/** How often the side panel refreshes the global Ask-the-Lead thread while the lead member is still answering. */
const ASK_POLL_MS = 900;

const opensElsewhere = (e: MouseEvent<HTMLAnchorElement>) => e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0;

function pendingFileKey(f: PendingFile): string {
  return f.file ? `file:${f.file.name}:${f.file.size}:${f.file.lastModified}` : `folder:${f.id}`;
}

function RouteIcon({ route }: { route: WorkspaceAskRoute }) {
  if (route.kind === 'project') return <BoardIcon size={15} />;
  if (route.kind === 'automation') return <ClockIcon size={15} />;
  if (route.kind === 'settings') return <SettingsIcon size={15} />;
  if (route.kind === 'action') {
    if (route.target === 'inbox') return <BellIcon size={15} />;
    if (route.target === 'tour') return <SparkleIcon size={15} />;
    return <PlusIcon size={15} />;
  }
  return <FollowUpIcon size={15} />;
}

interface Props {
  hasReadyMember?: boolean;
  conversations: readonly ConversationSummary[];
  groups: readonly ConversationGroup[];
  /** Changes whenever background Ask-the-Lead status changes in InboxSummary (keeps panel synced across tabs). */
  syncSignal: string;
  /** Optional stage-coaching request triggered by clicking one of the 4 stages on the Home coaching card. */
  pendingCoachingStage?: { stage: CoachingStageId; nonce: number };
  onCoachingStageConsumed?: () => void;
  /** One-click handoff from a Lead coaching reply into New chat, New project, or New automation with draft + files. */
  onApplyRouteDraft?: (target: WorkspaceAskDraftTarget, draft: WorkspaceAskRouteDraft, files: PendingFile[]) => void;
  onUpdated: () => void;
  onOpenInbox: () => void;
  onOpenTour: () => void;
  onNavigated: () => void;
  onResize?: (width: number | undefined, final: boolean) => void;
  onClose: () => void;
}

/**
 * Right-hand global Ask-the-Lead side panel reusing the `SideFollowUpPanel` / `ProjectAskPanel`
 * layout & controls (with `PanelDivider` on wide screens > 1100px and full-screen modal dialog below
 * 1100px). Runs in the background on the server so closing the panel, switching views, or reloading
 * never interrupts the lead member; notifies the user when answered, and keeps the preset starter
 * questions right inside the panel.
 */
export function LeadAskPanel({
  hasReadyMember = true,
  conversations,
  groups,
  syncSignal,
  pendingCoachingStage,
  onCoachingStageConsumed,
  onApplyRouteDraft,
  onUpdated,
  onOpenInbox,
  onOpenTour,
  onNavigated,
  onResize,
  onClose,
}: Props) {
  const { t, lang } = useI18n();
  const ttsSnap = useTtsSnapshot();
  const s = t.sidebar;
  const f = t.sideFollowUp;
  const seenAnswersRef = useRef<Set<string> | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const [narrow, setNarrow] = useState(() => matchMedia('(max-width: 1100px)').matches);
  useEffect(() => {
    const media = matchMedia('(max-width: 1100px)');
    const changed = () => setNarrow(media.matches);
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
  }, []);
  useDialog(panelRef, onClose, narrow);

  const [thread, setThread] = useState<WorkspaceAskThread | undefined>(undefined);
  const [loadError, setLoadError] = useState('');
  const [retrySeq, setRetrySeq] = useState(0);
  const [draft, setDraft] = useState('');
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [handoffBusyKey, setHandoffBusyKey] = useState<string | null>(null);
  const [error, setError] = useState('');
  const { addFiles, removeFile, onPaste, dragging, dropZone } = useMessageFiles(files, setFiles, setError);
  /** Local File objects uploaded in this Ask-Lead session so one-click handoffs can carry them directly into creation forms. */
  const [sessionFiles, setSessionFiles] = useState<PendingFile[]>([]);
  const consumedStageNonceRef = useRef<number>(0);
  const stageResettingRef = useRef(false);
  const sendingRef = useRef(false);
  const mountedRef = useRef(true);
  const hasThreadRef = useRef(false);
  const syncGenRef = useRef(0);
  const onUpdatedRef = useRef(onUpdated);
  onUpdatedRef.current = onUpdated;
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const narrowRef = useRef(narrow);
  narrowRef.current = narrow;
  const wasStreamingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const messages = thread?.messages ?? [];
  const streaming = messages.some((m) => m.status === 'streaming');

  // Focus composer on desktop when opened.
  useEffect(() => {
    if (!narrowRef.current && hasReadyMember) {
      requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    }
  }, [hasReadyMember]);

  // Stream live updates (initial snapshot, incremental answer text deltas, and completion/error/stop/clear)
  // over authenticated SSE while the panel is open, reconnecting with backoff on transient drops.
  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let retries = 0;

    const applyEvent = (ev: WorkspaceAskStreamEvent) => {
      if (stageResettingRef.current) return;
      if (ev.type === 'thread') {
        hasThreadRef.current = true;
        const stillStreaming = ev.thread.messages.some((m) => m.status === 'streaming');
        const ended = wasStreamingRef.current && !stillStreaming;
        wasStreamingRef.current = stillStreaming;
        setThread(ev.thread);
        setLoadError('');
        if (ended) onUpdatedRef.current();
      } else if (ev.type === 'delta') {
        setThread((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            messages: prev.messages.map((m) => (m.id === ev.messageId && m.status === 'streaming' ? { ...m, text: ev.text } : m)),
          };
        });
      }
    };

    const connect = async () => {
      try {
        const res = await api.workspaceAskEvents(controller.signal);
        retries = 0;
        const reader = res.body?.getReader();
        if (!reader) {
          const loaded = await api.workspaceAskThread(controller.signal);
          if (!alive || controller.signal.aborted) return;
          applyEvent({ type: 'thread', thread: loaded });
          return;
        }
        const decoder = new TextDecoder();
        let buffer = '';
        while (alive && !controller.signal.aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const { messages: chunks, rest } = sseMessages(buffer);
          buffer = rest;
          for (const raw of chunks) {
            try {
              const ev = JSON.parse(raw) as WorkspaceAskStreamEvent;
              if (ev && (ev.type === 'thread' || ev.type === 'delta')) applyEvent(ev);
            } catch {
              /* ignore malformed event */
            }
          }
        }
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        if (!hasThreadRef.current) setLoadError(err instanceof Error ? err.message : String(err));
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) return;
        retries += 1;
      }
      if (alive && !controller.signal.aborted) {
        const delay = retries <= 1 ? ASK_POLL_MS : retries === 2 ? 2000 : 5000;
        reconnectTimer = setTimeout(() => void connect(), delay);
      }
    };

    void connect();
    return () => {
      alive = false;
      clearTimeout(reconnectTimer);
      controller.abort();
    };
  }, [retrySeq]);

  // Refresh snapshot when external InboxSummary signals a state change (backup if SSE was reconnecting).
  useEffect(() => {
    if (!syncSignal) return;
    const gen = ++syncGenRef.current;
    const controller = new AbortController();
    api
      .workspaceAskThread(controller.signal)
      .then((loaded) => {
        if (controller.signal.aborted || syncGenRef.current !== gen || stageResettingRef.current) return;
        hasThreadRef.current = true;
        setThread((prev) => {
          const merged = mergeWorkspaceAskThread(prev, loaded);
          wasStreamingRef.current = merged.messages.some((m) => m.status === 'streaming');
          return merged;
        });
        setLoadError('');
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [syncSignal]);

  // Auto-resize composer textarea cleanly (identical to SideFollowUpPanel & ProjectAskPanel).
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    if (draft) el.style.height = `${Math.min(144, el.scrollHeight)}px`;
  }, [draft, hasReadyMember]);

  // Keep latest message visible as questions, answers, and recovery notices arrive.
  const lastMsg = messages.at(-1);
  useEffect(() => {
    const el = listRef.current;
    if (!el || !messages.length) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length, lastMsg?.text.length, lastMsg?.notices?.length, lastMsg?.status]);

  const leadProvider = thread?.leadProvider ?? 'claude';
  const providerTag = thread?.leadName || providerLabel(leadProvider);

  // Auto-read (or live stream-read) newly arriving Ask-the-Lead answers, and
  // stop TTS / prune seen IDs whenever an edit, clear, or cross-tab SSE update removes a message.
  const streamOffsetsRef = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    if (!thread) return;
    const liveIds = new Set(thread.messages.map((m) => m.id));
    const activeSource = ttsPlayer.getSnapshot().current?.sourceId;
    if (activeSource?.startsWith('lead-ask:') && !liveIds.has(activeSource.slice('lead-ask:'.length))) {
      ttsPlayer.stop();
    }
    if (seenAnswersRef.current === null) {
      seenAnswersRef.current = new Set(thread.messages.filter((m) => m.role === 'agent' && m.status !== 'streaming').map((m) => m.id));
      return;
    }
    for (const id of [...seenAnswersRef.current]) {
      if (!liveIds.has(id)) seenAnswersRef.current.delete(id);
    }
    for (const id of [...streamOffsetsRef.current.keys()]) {
      if (!liveIds.has(id)) streamOffsetsRef.current.delete(id);
    }
    for (const m of thread.messages) {
      if (m.role !== 'agent') continue;
      if (seenAnswersRef.current.has(m.id)) continue;
      const finished = m.status !== 'streaming';
      const hasOffset = streamOffsetsRef.current.has(m.id);
      if (ttsSnap.streamRead || hasOffset) {
        const prev = streamOffsetsRef.current.get(m.id) ?? 0;
        const delta = extractStreamingTextDelta(m.text, prev, { lang, flush: finished });
        streamOffsetsRef.current.set(m.id, delta.nextOffset);
        if (delta.text || finished) {
          ttsPlayer.streamPush({
            sourceId: `lead-ask:${m.id}`,
            speakerKey: '__lead__',
            speakerName: t.tts.strip.leadSpeaker,
            provider: leadProvider,
            lang,
            segments: delta.text ? [delta.text] : [],
            done: finished,
          });
        }
        if (finished) {
          seenAnswersRef.current.add(m.id);
          streamOffsetsRef.current.delete(m.id);
        }
        continue;
      }
      if (m.status !== 'done' || !m.text.trim()) continue;
      seenAnswersRef.current.add(m.id);
      ttsPlayer.enqueueAutoReadText({
        sourceId: `lead-ask:${m.id}`,
        text: m.text,
        speakerKey: '__lead__',
        speakerName: t.tts.strip.leadSpeaker,
        provider: leadProvider,
        lang,
      });
    }
  }, [thread, leadProvider, lang, t.tts.strip.leadSpeaker, ttsSnap.streamRead]);
  const profileTarget = useMemo(
    () => ({
      provider: leadProvider,
      name: s.askLeadTitle,
      role: s.askLeadIntro,
      isLead: true,
    }),
    [leadProvider, s.askLeadTitle, s.askLeadIntro],
  );

  const busy = sending || stopping || clearing || streaming;
  const noMembers = !hasReadyMember && messages.length === 0 && !busy;
  const canClear = (messages.length > 0 || Boolean(error)) && !busy;
  const canSubmit = (Boolean(draft.trim()) || files.length > 0) && !busy && !noMembers;

  const insertVoice = (spoken: string) => {
    setError('');
    const el = inputRef.current;
    const current = draftRef.current;
    const from = el?.selectionStart ?? current.length;
    const to = el?.selectionEnd ?? from;
    const next = insertTranscript(current, from, to, spoken);
    const bounded = next.text.slice(0, WORKSPACE_ASK_LIMITS.questionChars);
    setDraft(bounded);
    requestAnimationFrame(() => {
      el?.focus({ preventScroll: true });
      const pos = Math.min(next.caret, bounded.length);
      el?.setSelectionRange(pos, pos);
    });
  };

  const submit = async (question = draft) => {
    const text = question.trim();
    const attachedNow = files;
    if ((!text && !attachedNow.length) || busy || sendingRef.current || noMembers) return;
    sendingRef.current = true;
    setError('');
    setSending(true);
    try {
      const uploads = attachedNow.length ? await readUploads(attachedNow, t.composer.readFailed) : undefined;
      const updated = await api.askWorkspace(text, uploads);
      if (!mountedRef.current) return;
      hasThreadRef.current = true;
      setThread((prev) => {
        const merged = mergeWorkspaceAskThread(prev, updated);
        wasStreamingRef.current = merged.messages.some((m) => m.status === 'streaming');
        return merged;
      });
      setLoadError('');
      if (attachedNow.length) {
        setSessionFiles((prev) => {
          const seen = new Set(prev.map(pendingFileKey));
          const added = attachedNow.filter((f) => {
            const k = pendingFileKey(f);
            if (seen.has(k)) return false;
            seen.add(k);
            return true;
          });
          return added.length ? [...prev, ...added] : prev;
        });
      }
      setDraft('');
      setFiles([]);
      onUpdatedRef.current();
    } catch (e) {
      if (mountedRef.current) setError((e as Error).message);
    } finally {
      sendingRef.current = false;
      if (mountedRef.current) setSending(false);
    }
  };

  // Every click on a Home 4-stage button clears Ask Lead history & attachments first and starts fresh from step 1.
  const startStageCoaching = async (stage: CoachingStageId) => {
    const prompt = t.coaching.stageCoachPrompts[stage].trim();
    if (!prompt || sendingRef.current || !hasReadyMember) return;
    sendingRef.current = true;
    stageResettingRef.current = true;
    setError('');
    setSending(true);
    if (ttsPlayer.getSnapshot().current?.sourceId?.startsWith('lead-ask:')) ttsPlayer.stop();
    seenAnswersRef.current?.clear();
    streamOffsetsRef.current.clear();
    setSessionFiles([]);
    setDraft('');
    setFiles([]);
    setThread((prev) => (prev ? { ...prev, messages: [] } : prev));
    wasStreamingRef.current = false;
    try {
      if (streaming) {
        await api.stopWorkspaceAsk();
      }
      let cleared: WorkspaceAskThread;
      try {
        cleared = await api.clearWorkspaceAsk();
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          await api.stopWorkspaceAsk();
          cleared = await api.clearWorkspaceAsk();
        } else {
          throw e;
        }
      }
      if (!mountedRef.current) return;
      hasThreadRef.current = true;
      setThread(cleared);
      stageResettingRef.current = false;
      const updated = await api.askWorkspace(prompt, undefined, stage);
      if (!mountedRef.current) return;
      hasThreadRef.current = true;
      setThread((prev) => {
        const merged = mergeWorkspaceAskThread(prev, updated);
        wasStreamingRef.current = merged.messages.some((m) => m.status === 'streaming');
        return merged;
      });
      setLoadError('');
      onUpdatedRef.current();
    } catch (e) {
      stageResettingRef.current = false;
      if (mountedRef.current) setError((e as Error).message);
    } finally {
      stageResettingRef.current = false;
      sendingRef.current = false;
      if (mountedRef.current) setSending(false);
    }
  };

  // Auto-start guided coaching when the user clicked one of the 4 stage buttons on the Home coaching card.
  useEffect(() => {
    if (!pendingCoachingStage) return;
    if (consumedStageNonceRef.current === pendingCoachingStage.nonce) return;
    if (!hasReadyMember) {
      consumedStageNonceRef.current = pendingCoachingStage.nonce;
      onCoachingStageConsumed?.();
      return;
    }
    if (sending || clearing || stopping || sendingRef.current) return;
    consumedStageNonceRef.current = pendingCoachingStage.nonce;
    onCoachingStageConsumed?.();
    void startStageCoaching(pendingCoachingStage.stage);
  }, [pendingCoachingStage, hasReadyMember, sending, clearing, stopping, t, onCoachingStageConsumed]);

  const editMessage = async (messageId: string, question: string): Promise<boolean> => {
    const text = question.trim();
    const hasFiles = Boolean(messages.find((m) => m.id === messageId)?.attachments?.length);
    if ((!text && !hasFiles) || busy || sendingRef.current || noMembers) return false;
    sendingRef.current = true;
    setError('');
    setSending(true);
    try {
      const updated = await api.editWorkspaceAsk(messageId, text);
      if (!mountedRef.current) return false;
      hasThreadRef.current = true;
      setThread((prev) => {
        const merged = mergeWorkspaceAskThread(prev, updated);
        wasStreamingRef.current = merged.messages.some((m) => m.status === 'streaming');
        return merged;
      });
      setLoadError('');
      onUpdatedRef.current();
      return true;
    } catch (e) {
      if (mountedRef.current) setError((e as Error).message);
      return false;
    } finally {
      sendingRef.current = false;
      if (mountedRef.current) setSending(false);
    }
  };

  const retryMessage = async (messageId: string): Promise<void> => {
    if (busy || sendingRef.current || noMembers) return;
    sendingRef.current = true;
    setError('');
    setSending(true);
    try {
      const updated = await api.retryWorkspaceAsk(messageId);
      if (!mountedRef.current) return;
      hasThreadRef.current = true;
      setThread((prev) => {
        const merged = mergeWorkspaceAskThread(prev, updated);
        wasStreamingRef.current = merged.messages.some((m) => m.status === 'streaming');
        return merged;
      });
      setLoadError('');
      onUpdatedRef.current();
    } catch (e) {
      if (mountedRef.current) setError((e as Error).message);
    } finally {
      sendingRef.current = false;
      if (mountedRef.current) setSending(false);
    }
  };

  const stop = async () => {
    if (stopping) return;
    setStopping(true);
    setError('');
    try {
      const updated = await api.stopWorkspaceAsk();
      if (!mountedRef.current) return;
      hasThreadRef.current = true;
      setThread(updated);
      wasStreamingRef.current = false;
      onUpdatedRef.current();
    } catch (e) {
      if (mountedRef.current) setError((e as Error).message);
    } finally {
      if (mountedRef.current) setStopping(false);
    }
  };

  const clear = async () => {
    if (busy) return;
    setClearing(true);
    setError('');
    try {
      const updated = await api.clearWorkspaceAsk();
      if (!mountedRef.current) return;
      if (ttsSnap.current?.sourceId?.startsWith('lead-ask:')) ttsPlayer.stop();
      seenAnswersRef.current?.clear();
      setSessionFiles([]);
      hasThreadRef.current = true;
      setThread(updated);
      wasStreamingRef.current = false;
      onUpdatedRef.current();
    } catch (e) {
      if (mountedRef.current) setError((e as Error).message);
    } finally {
      if (mountedRef.current) setClearing(false);
    }
  };

  const handleLinkClick = (e: MouseEvent<HTMLAnchorElement>, resolved: ReturnType<typeof resolveWorkspaceRoute>) => {
    if (opensElsewhere(e)) return;
    onNavigated();
    if (narrowRef.current) onClose();
    if (resolved.settingsItem) {
      const item = resolved.settingsItem;
      requestAnimationFrame(() => revealItem(item));
    } else if (resolved.settingsSection) {
      const section = resolved.settingsSection;
      requestAnimationFrame(() => scrollToSection(section, true));
    }
  };

  const handleActionClick = (action: 'inbox' | 'tour') => {
    onNavigated();
    if (narrowRef.current) onClose();
    if (action === 'inbox') onOpenInbox();
    else onOpenTour();
  };

  /** Unique local PendingFile objects collected in this session plus anything currently staged in the composer tray. */
  const localCarriedFiles = useMemo(() => {
    const out: PendingFile[] = [];
    const seen = new Set<string>();
    for (const f of [...sessionFiles, ...files]) {
      const k = pendingFileKey(f);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(f);
    }
    return out;
  }, [sessionFiles, files]);

  /** Non-folder server attachments from earlier turns (used as fallback if the page was reloaded mid-coaching). */
  const persistedSingleAttachments = useMemo(
    () => messages.flatMap((m) => (m.role === 'user' && m.attachments ? m.attachments.filter((a) => !isFolderAttachment(a)) : [])),
    [messages],
  );
  const carriedFileCount = localCarriedFiles.length || persistedSingleAttachments.length;

  const handleHandoffClick = async (key: string, target: WorkspaceAskDraftTarget, routeDraft: WorkspaceAskRouteDraft) => {
    if (!onApplyRouteDraft || handoffBusyKey) return;
    let carried: PendingFile[] = localCarriedFiles;
    if (!carried.length && persistedSingleAttachments.length) {
      setHandoffBusyKey(key);
      try {
        const fetched: PendingFile[] = [];
        for (const att of persistedSingleAttachments) {
          const res = await fetch(api.workspaceAskAttachmentUrl(att.id), { credentials: 'same-origin' });
          if (!res.ok) continue;
          const blob = await res.blob();
          const file = new File([blob], att.name, { type: att.mimeType || blob.type || 'application/octet-stream' });
          fetched.push({ id: Date.now() + fetched.length, file });
        }
        carried = fetched;
      } catch {
        carried = [];
      } finally {
        if (mountedRef.current) setHandoffBusyKey(null);
      }
    }
    onApplyRouteDraft(target, routeDraft, carried);
    onNavigated();
    onClose();
  };

  return (
    <>
      {!narrow && onResize && (
        <PanelDivider panel={panelRef} onResize={onResize} label={t.appPreview.resize} title={t.appPreview.resizeTitle} />
      )}
      <aside
        ref={panelRef}
        className="app-preview side-follow-up-panel lead-ask-panel"
        role={narrow ? 'dialog' : 'region'}
        aria-modal={narrow || undefined}
        aria-label={s.askLeadTitle}
        tabIndex={-1}
        style={{ ['--accent' as string]: providerColor(leadProvider) }}
      >
        <header className="side-follow-up-head">
          <div className="side-follow-up-identity">
            <MemberAvatarButton target={profileTarget} className="side-follow-up-avatar-btn" avatarClassName="side-follow-up-avatar" />
            <MemberIdentity target={profileTarget} at={false} showAvatar={false} className="ellipsis side-followup-identity" />
          </div>
          <div className="side-follow-up-head-actions lead-ask-head-actions">
            {canClear && (
              <button type="button" className="ghost small-button lead-ask-clear" disabled={clearing} onClick={() => void clear()}>
                {s.askLeadClear}
              </button>
            )}
            <DialogClose onClick={onClose} />
          </div>
          <div className="side-follow-up-head-meta">
            {thread && <span className="provider-tag">{providerTag}</span>}
            <span className="task-tag">{s.askLeadReadOnly}</span>
            <span className="side-follow-up-privacy">{s.askLeadSubtitle}</span>
          </div>
        </header>

        {ttsSnap.state !== 'idle' && ttsSnap.current?.sourceId?.startsWith('lead-ask:') && <TtsPlaybackStrip embedded />}

        <div className="side-follow-up-messages" ref={listRef}>
          {thread === undefined && loadError ? (
            <div className="task-history-error">
              <span className="group-error" role="alert">
                {loadError}
              </span>
              <button type="button" className="ghost small-button" onClick={() => setRetrySeq((n) => n + 1)}>
                {t.dialogs.retry}
              </button>
            </div>
          ) : thread === undefined ? (
            <Loading />
          ) : noMembers ? (
            <div className="lead-ask-empty">
              <div className="lead-ask-empty-head">
                <SparkleIcon size={18} />
                <h3>{s.askLeadNoMembersTitle}</h3>
              </div>
              <p className="muted small">{s.askLeadNoMembersBody}</p>
              <div className="lead-ask-empty-actions">
                <a
                  className="primary lead-ask-empty-cta"
                  href={settingsHref('overview')}
                  onClick={(e) => handleLinkClick(e, { href: settingsHref('overview'), settingsSection: 'overview', gone: false })}
                >
                  {s.askLeadAddMember}
                </a>
                <button type="button" className="ghost" onClick={() => handleActionClick('tour')}>
                  {s.askLeadOpenTour}
                </button>
              </div>
            </div>
          ) : messages.length === 0 ? (
            <div className="lead-ask-welcome">
              <p className="muted small lead-ask-intro-text">{s.askLeadIntro}</p>
              <div className="lead-ask-starters" role="group" aria-label={s.askLeadTitle}>
                {s.askLeadStarters.map((prompt) => (
                  <button key={prompt} type="button" className="ghost lead-ask-starter" disabled={busy} onClick={() => void submit(prompt)}>
                    <SparkleIcon size={14} />
                    <span>{prompt}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((m) =>
              m.role === 'user' ? (
                <LeadAskUserMessage key={m.id} m={m} canEdit={!busy && !noMembers} onResend={editMessage} />
              ) : (
                (() => {
                  const sourceId = `lead-ask:${m.id}`;
                  const speaking = ttsSnap.current?.sourceId === sourceId && ttsSnap.state !== 'idle';
                  return (
                    <div key={m.id} className={`side-follow-up-msg agent${speaking ? ' tts-speaking-highlight' : ''}`}>
                      {m.notices && m.notices.length > 0 && (
                        <div className="side-follow-up-notices">
                          {m.notices.map((notice, idx) => (
                            <p key={`${m.id}:notice:${idx}`} className="warn-line small msg-notice" role="note">
                              {notice}
                            </p>
                          ))}
                        </div>
                      )}
                      {m.text ? (
                        <Markdown text={m.text} />
                      ) : m.status === 'streaming' ? (
                        <div className="typing project-ask-typing" role="status" aria-live="polite" aria-label={s.askLeadAsking}>
                          <LogoSpinner size={16} />
                          <span className="muted small">{s.askLeadAsking}</span>
                        </div>
                      ) : null}
                      {m.status === 'streaming' && m.text && (
                        <div className="typing" role="status" aria-live="polite" aria-label={s.askLeadAsking}>
                          <LogoSpinner size={14} />
                        </div>
                      )}
                      {m.status === 'error' && <div className="msg-error">⚠ {m.error}</div>}
                      {m.status === 'aborted' && <p className="muted small">{f.stopped}</p>}
                      {(m.status === 'error' || m.status === 'aborted') && !busy && !noMembers && (
                        <div className="side-follow-up-retry-row">
                          <button
                            type="button"
                            className="ghost small-button side-follow-up-retry-btn"
                            title={t.message.retryTitle}
                            onClick={() => void retryMessage(m.id)}
                          >
                            <RetryIcon size={14} />
                            <span>{t.message.retry}</span>
                          </button>
                        </div>
                      )}
                      {m.routes && m.routes.length > 0 && (
                        <div className="lead-ask-routes">
                          <p className="lead-ask-routes-title small muted">{s.askLeadRoutesTitle}</p>
                          <ul className="lead-ask-route-list">
                            {m.routes.map((route) => {
                              const key = `${route.kind}:${route.target}:${route.section ?? ''}`;
                              const resolved = resolveWorkspaceRoute(route, { conversations, groups });
                              const kindLabel = s.askLeadRouteKinds[route.kind];
                              if (resolved.gone) {
                                return (
                                  <li key={key} className="lead-ask-route-item gone">
                                    <div className="lead-ask-route-card">
                                      <span className="lead-ask-route-icon" aria-hidden="true">
                                        <RouteIcon route={route} />
                                      </span>
                                      <span className="lead-ask-route-copy">
                                        <span className="lead-ask-route-top">
                                          <span className="lead-ask-route-label">{route.label}</span>
                                          <span className="task-tag">{kindLabel}</span>
                                        </span>
                                        <span className="muted small">{s.askLeadRouteGone}</span>
                                      </span>
                                    </div>
                                  </li>
                                );
                              }
                              if (resolved.action) {
                                const act = resolved.action;
                                return (
                                  <li key={key} className="lead-ask-route-item">
                                    <button type="button" className="lead-ask-route-card" onClick={() => handleActionClick(act)}>
                                      <span className="lead-ask-route-icon" aria-hidden="true">
                                        <RouteIcon route={route} />
                                      </span>
                                      <span className="lead-ask-route-copy">
                                        <span className="lead-ask-route-top">
                                          <span className="lead-ask-route-label">{route.label}</span>
                                          <span className="task-tag">{kindLabel}</span>
                                        </span>
                                        {route.reason && <span className="muted small lead-ask-route-reason">{route.reason}</span>}
                                      </span>
                                      <span className="lead-ask-route-arrow" aria-hidden="true">
                                        <ArrowUpRightIcon size={15} />
                                      </span>
                                    </button>
                                  </li>
                                );
                              }
                              if (route.draft && workspaceAskDraftAllowed(route.kind, route.target) && onApplyRouteDraft) {
                                const draftTarget = route.target;
                                const routeDraft = route.draft;
                                const busyHere = handoffBusyKey === key;
                                return (
                                  <li key={key} className="lead-ask-route-item is-handoff">
                                    <button
                                      type="button"
                                      className="lead-ask-route-card is-handoff"
                                      disabled={Boolean(handoffBusyKey)}
                                      onClick={() => void handleHandoffClick(key, draftTarget, routeDraft)}
                                    >
                                      <span className="lead-ask-route-icon" aria-hidden="true">
                                        <SparkleIcon size={15} />
                                      </span>
                                      <span className="lead-ask-route-copy">
                                        <span className="lead-ask-route-top">
                                          <span className="lead-ask-route-label">{route.label}</span>
                                          <span className="task-tag">{kindLabel}</span>
                                        </span>
                                        {route.reason && <span className="muted small lead-ask-route-reason">{route.reason}</span>}
                                        {routeDraft.prompt && (
                                          <span className="lead-ask-handoff-prompt-box">
                                            <span className="lead-ask-handoff-prompt small">{routeDraft.prompt}</span>
                                          </span>
                                        )}
                                        <span className="lead-ask-handoff-chips">
                                          {routeDraft.projectName && (
                                            <span className="lead-ask-handoff-chip">{routeDraft.projectName}</span>
                                          )}
                                          {routeDraft.cwds?.map((cwd) => (
                                            <span key={cwd} className="lead-ask-handoff-chip">
                                              <FolderIcon size={12} />
                                              <span>{cwd}</span>
                                            </span>
                                          ))}
                                          {routeDraft.leadReview && (
                                            <span className="lead-ask-handoff-chip">{t.coaching.handoff.leadReviewOn}</span>
                                          )}
                                          {carriedFileCount > 0 && (
                                            <span className="lead-ask-handoff-chip">
                                              <PaperclipIcon size={12} />
                                              <span>{t.coaching.handoff.filesCarried(carriedFileCount)}</span>
                                            </span>
                                          )}
                                        </span>
                                        <span className="lead-ask-handoff-cta small">
                                          <span>{busyHere ? t.coaching.handoff.loadingFiles : t.coaching.handoff.cta}</span>
                                          <ArrowUpRightIcon size={13} />
                                        </span>
                                      </span>
                                    </button>
                                  </li>
                                );
                              }
                              return (
                                <li key={key} className="lead-ask-route-item">
                                  <a className="lead-ask-route-card" href={resolved.href} onClick={(e) => handleLinkClick(e, resolved)}>
                                    <span className="lead-ask-route-icon" aria-hidden="true">
                                      <RouteIcon route={route} />
                                    </span>
                                    <span className="lead-ask-route-copy">
                                      <span className="lead-ask-route-top">
                                        <span className="lead-ask-route-label">{route.label}</span>
                                        <span className="task-tag">{kindLabel}</span>
                                      </span>
                                      {route.reason && <span className="muted small lead-ask-route-reason">{route.reason}</span>}
                                    </span>
                                    <span className="lead-ask-route-arrow" aria-hidden="true">
                                      <ArrowUpRightIcon size={15} />
                                    </span>
                                  </a>
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      )}
                      {m.status !== 'streaming' && (m.text || hasSideFollowUpMeta(m.meta)) && (
                        <div className="side-follow-up-msg-foot">
                          {m.text && (
                            <>
                              <CopyButton className="msg-action icon-action" iconOnly icon={<CopyIcon size={16} />} text={() => m.text} />
                              <button
                                type="button"
                                className={`msg-action icon-action${speaking ? ' tts-active' : ''}`}
                                title={speaking ? t.tts.stopListeningTitle : t.tts.listenTitle}
                                aria-label={speaking ? t.tts.stopListening : t.tts.listen}
                                aria-pressed={speaking}
                                onClick={() =>
                                  ttsPlayer.playText({
                                    sourceId,
                                    text: m.text,
                                    speakerKey: '__lead__',
                                    speakerName: t.tts.strip.leadSpeaker,
                                    provider: leadProvider,
                                    lang,
                                  })
                                }
                              >
                                {speaking ? <StopSquareIcon size={15} /> : <SpeakerIcon size={16} />}
                              </button>
                            </>
                          )}
                          {hasSideFollowUpMeta(m.meta) && <span className="msg-meta">{formatSideFollowUpMeta(m.meta, t.message)}</span>}
                        </div>
                      )}
                    </div>
                  );
                })()
              ),
            )
          )}
        </div>

        {!noMembers && (
          <footer className={`side-follow-up-composer${dragging ? ' dragging' : ''}`} {...dropZone}>
            {error && (
              <div className="error-line" role="alert">
                <span>{error}</span>
                <button
                  type="button"
                  className="icon-button side-follow-up-alert-close"
                  onClick={() => setError('')}
                  aria-label={t.common.close}
                >
                  <svg
                    width={14}
                    height={14}
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <path d="M4 4l8 8M12 4l-8 8" />
                  </svg>
                </button>
              </div>
            )}
            <div className={`side-follow-up-input-box${dragging ? ' dragging' : ''}`}>
              <AttachmentTray files={files} removeFile={removeFile} />
              <div className="side-follow-up-input-row">
                <AttachmentPicker addFiles={addFiles} onNotice={setError} />
                <textarea
                  ref={inputRef}
                  rows={1}
                  value={draft}
                  maxLength={WORKSPACE_ASK_LIMITS.questionChars}
                  readOnly={sending}
                  placeholder={messages.length > 0 ? s.askLeadFollowUpPlaceholder : s.askLeadPlaceholder}
                  aria-label={messages.length > 0 ? s.askLeadFollowUpPlaceholder : s.askLeadPlaceholder}
                  onChange={(e) => {
                    setError('');
                    setDraft(e.target.value);
                  }}
                  onPaste={onPaste}
                  onKeyDown={(e) => {
                    if (isImeComposing(e)) return;
                    if (enterSends(e, isTouchScreen())) {
                      e.preventDefault();
                      void submit();
                    }
                  }}
                />
                <div className="side-follow-up-actions">
                  <VoiceButton
                    onText={insertVoice}
                    onError={setError}
                    onOpenSettings={() => {
                      onNavigated();
                      if (narrowRef.current) onClose();
                    }}
                  />
                  {streaming ? (
                    <button
                      type="button"
                      className="danger side-follow-up-send"
                      disabled={stopping}
                      aria-label={s.askLeadStop}
                      title={s.askLeadStop}
                      onClick={() => void stop()}
                    >
                      <svg width={14} height={14} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                        <rect x="3" y="3" width="10" height="10" rx="2" />
                      </svg>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="primary side-follow-up-send"
                      disabled={!canSubmit}
                      aria-label={s.askLeadSend}
                      title={s.askLeadSend}
                      onClick={() => void submit()}
                    >
                      {sending ? (
                        <LogoSpinner size={14} />
                      ) : (
                        <svg
                          width={16}
                          height={16}
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path d="M12 19V5" />
                          <path d="M5 12l7-7 7 7" />
                        </svg>
                      )}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </footer>
        )}
      </aside>
    </>
  );
}

/** One user question inside the global Ask-the-Lead panel, with copy and inline edit-and-resend. */
function LeadAskUserMessage({
  m,
  canEdit,
  onResend,
}: {
  m: WorkspaceAskMessage;
  canEdit: boolean;
  onResend: (messageId: string, text: string) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const s = t.sideFollowUp;
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const ref = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [draft]);

  if (draft === null) {
    return (
      <div className="side-follow-up-msg user">
        <div className="side-follow-up-bubble">
          {m.attachments?.length ? <LeadAskAttachments files={m.attachments} /> : null}
          {m.text ? <Markdown text={m.text} breaks /> : null}
        </div>
        {(m.text || canEdit) && (
          <div className="msg-actions side-follow-up-user-actions">
            {m.text && <CopyButton className="msg-action icon-action" iconOnly icon={<CopyIcon size={16} />} text={() => m.text} />}
            {canEdit && (
              <button
                type="button"
                className="msg-action icon-action"
                title={t.message.edit}
                aria-label={t.message.edit}
                onClick={() => setDraft(m.text)}
              >
                <PencilIcon size={16} />
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  const hasFiles = Boolean(m.attachments?.length);
  const ready = (draft.trim().length > 0 || hasFiles) && canEdit && !saving;
  const submit = async () => {
    if (!ready || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const ok = await onResend(m.id, draft);
      if (ok) setDraft(null);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const onBoxKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (isImeComposing(e)) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopPropagation();
      if (!saving) setDraft(null);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeComposing(e)) return;
    if (enterSends(e, isTouchScreen())) {
      e.preventDefault();
      void submit();
    }
  };

  return (
    <div className="side-follow-up-msg user editing">
      {m.attachments?.length ? (
        <div className="side-follow-up-bubble">
          <LeadAskAttachments files={m.attachments} />
        </div>
      ) : null}
      <div className="edit-box side-follow-up-edit-box" onKeyDown={onBoxKeyDown}>
        <textarea
          ref={ref}
          value={draft}
          maxLength={WORKSPACE_ASK_LIMITS.questionChars}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
          rows={2}
          autoFocus
          aria-label={t.message.editLabel}
        />
        <div className="edit-foot">
          <span className="muted small">{canEdit || saving ? s.resendNote : s.busyNote}</span>
          <button type="button" className="ghost small-button" disabled={saving} onClick={() => setDraft(null)}>
            {t.common.cancel}
          </button>
          <button type="button" className="primary small-button" disabled={!ready} onClick={() => void submit()}>
            {saving ? t.common.sending : t.common.send}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Files, folders, and inline images attached to a user's Ask-the-Lead message. */
function LeadAskAttachments({ files }: { files: NonNullable<WorkspaceAskMessage['attachments']> }) {
  const t = useT();
  const images = files.filter((f) => isInlineImage(f.mimeType));
  const others = files.filter((f) => !isInlineImage(f.mimeType));
  return (
    <div className="msg-attachments">
      {images.length > 0 && (
        <div className="msg-images">
          {images.map((f) => (
            <a key={f.id} href={api.workspaceAskAttachmentUrl(f.id)} target="_blank" rel="noreferrer" title={t.message.openImage(f.name)}>
              <img src={api.workspaceAskAttachmentUrl(f.id)} alt={f.name} loading="lazy" />
            </a>
          ))}
        </div>
      )}
      {others.map((f) =>
        isFolderAttachment(f) ? (
          <a
            key={f.id}
            className="file-chip"
            href={api.workspaceAskAttachmentUrl(f.id)}
            download={`${f.name}.zip`}
            title={t.message.downloadFolder(f.name)}
          >
            <FolderIcon size={14} />
            <span className="ellipsis">{f.name}</span>
            <span className="muted">{t.composer.folderSize(f.files ?? 0, formatBytes(f.size))}</span>
          </a>
        ) : (
          <a
            key={f.id}
            className="file-chip"
            href={api.workspaceAskAttachmentUrl(f.id)}
            download={f.name}
            title={t.message.download(f.name)}
          >
            <PaperclipIcon size={14} />
            <span className="ellipsis">{f.name}</span>
            <span className="muted">{formatBytes(f.size)}</span>
          </a>
        ),
      )}
    </div>
  );
}
