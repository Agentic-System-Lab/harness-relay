import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  applyProjectAskDelta,
  askAdjustmentStartsReview,
  askRelayDispatches,
  askRouteWakesTask,
  mergeProjectAskThread,
} from '../../shared/projectAsk';
import {
  PROJECT_ASK_LIMITS,
  isFolderAttachment,
  isInlineImage,
  providerLabel,
  type LinkedProjectSummary,
  type ProjectAdjustmentPlan,
  type ProjectAskListItem,
  type ProjectAskMessage,
  type ProjectAskStreamEvent,
  type ProjectAskSuggestedAdjustment,
  type ProjectAskSuggestedRelay,
  type ProjectAskSuggestedTask,
  type ProjectAskThread,
  type TaskThread,
} from '../../shared/types';
import { ApiError, api } from '../api';
import { sseMessages } from '../appPreview';
import { enterSends, isImeComposing, isTouchScreen } from '../chat';
import { useI18n, useT } from '../i18n';
import { clip, plainLine } from '../plainText';
import type { ProjectAskStarter } from '../projectAsk';
import { hashFor } from '../route';
import { formatSideFollowUpMeta, hasSideFollowUpMeta } from '../sideFollowUp';
import { ttsPlayer } from '../ttsPlayer';
import { useTtsSnapshot } from '../useTts';
import { formatBytes, providerColor } from '../util';
import { insertTranscript } from '../voice';
import { CopyButton } from './CopyButton';
import { DialogClose } from './DialogShell';
import {
  ArrowUpRightIcon,
  CopyIcon,
  FolderIcon,
  PaperclipIcon,
  PencilIcon,
  PlusIcon,
  RetryIcon,
  SparkleIcon,
  SpeakerIcon,
  StopSquareIcon,
  TrashIcon,
} from './icons';
import { Loading } from './Loading';
import { LogoSpinner } from './Logo';
import { Markdown } from './Markdown';
import { MemberAvatarButton, MemberIdentity } from './MemberAvatar';
import { AttachmentPicker, AttachmentTray, readUploads, useMessageFiles, type PendingFile } from './MessageFiles';
import { PanelDivider } from './PanelDivider';
import { useDialog } from './useDialog';
import { VoiceButton } from './VoiceInput';

/** Initial reconnect delay when the Ask-the-Project SSE stream drops transiently. */
const ASK_RECONNECT_MS = 900;

interface Props {
  groupId: string;
  projectName: string;
  /** Currently selected Ask-the-Project thread id, or `null` for blank new-question mode. */
  askId: string | null;
  /** Optional initial thread snapshot returned when auto-opening immediately after submitting an ask. */
  initialThread?: ProjectAskThread | null;
  /** Recent Ask-the-Project threads in this project (newest first) for in-panel history switching. */
  askThreads?: readonly ProjectAskListItem[];
  /** Context-aware starter prompts shown in blank new-question mode. */
  starters?: readonly ProjectAskStarter[];
  threads: readonly Pick<TaskThread, 'id' | 'title' | 'role'>[];
  linkedProjects?: readonly LinkedProjectSummary[];
  adjustmentPlan?: ProjectAdjustmentPlan;
  clarificationPending?: boolean;
  routedKeys: ReadonlySet<string>;
  onMarkRouted: (key: string) => void;
  onRoute: (task: ProjectAskSuggestedTask) => Promise<{ ok: true } | { ok: false; error?: string }>;
  requestedAdjustmentKeys: ReadonlySet<string>;
  onMarkAdjustmentRequested: (key: string) => void;
  onRequestAdjustment: (request: string) => Promise<{ ok: true } | { ok: false; error?: string }>;
  sentRelayKeys?: ReadonlySet<string>;
  onMarkRelaySent?: (key: string) => void;
  onSendRelay?: (relay: ProjectAskSuggestedRelay) => Promise<{ ok: true } | { ok: false; error?: string }>;
  onSelectAsk?: (askId: string | null) => void;
  onCreatedAsk?: (thread: ProjectAskThread) => void;
  onDeletedAsk?: (askId: string) => void;
  onMarkSeen?: (updatedAt: number) => void;
  onJumpMessage: (messageId: string) => void;
  onUpdated: () => void;
  onResize?: (width: number | undefined, final: boolean) => void;
  onClose: () => void;
}

/**
 * Right-hand Ask-the-Project side panel sharing the `.app-preview` slot and reusing the `SideFollowUpPanel`
 * layout & controls (with `PanelDivider` on wide screens and full-screen modal dialog below 1100px).
 * Supports both blank new-question mode (`askId === null`, with dynamic context-aware starters) and
 * persisted background lead member answers opened from the header or Project Messages,
 * plus in-panel history switching, thread deletion, follow-ups (with isolated uploads), inline
 * edit-and-resend, Stop cancellation, and explicit one-click routing to suggested tasks or project
 * adjustments.
 */
export function ProjectAskPanel({
  groupId,
  projectName,
  askId,
  initialThread,
  askThreads = [],
  starters = [],
  threads,
  linkedProjects = [],
  adjustmentPlan,
  clarificationPending = false,
  routedKeys,
  onMarkRouted,
  onRoute,
  requestedAdjustmentKeys,
  onMarkAdjustmentRequested,
  onRequestAdjustment,
  sentRelayKeys,
  onMarkRelaySent,
  onSendRelay,
  onSelectAsk,
  onCreatedAsk,
  onDeletedAsk,
  onMarkSeen,
  onJumpMessage,
  onUpdated,
  onResize,
  onClose,
}: Props) {
  const { t, lang } = useI18n();
  const ttsSnap = useTtsSnapshot();
  const k = t.taskGroup.askProject;
  const s = t.sideFollowUp;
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

  const initialThreadRef = useRef(initialThread);
  initialThreadRef.current = initialThread;
  const seededThreadRef = useRef<ProjectAskThread | null>(null);

  const [thread, setThread] = useState<ProjectAskThread | null | undefined>(() =>
    askId === null ? null : initialThread && initialThread.id === askId && initialThread.groupId === groupId ? initialThread : undefined,
  );
  const [loadError, setLoadError] = useState('');
  const [retrySeq, setRetrySeq] = useState(0);
  const [draft, setDraft] = useState('');
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  const { addFiles, removeFile, onPaste, dragging, dropZone } = useMessageFiles(files, setFiles, setError);
  const [sendingRouteKey, setSendingRouteKey] = useState<string | null>(null);
  const [sendingAdjustKey, setSendingAdjustKey] = useState<string | null>(null);
  const [sendingRelayKey, setSendingRelayKey] = useState<string | null>(null);
  const sendingRef = useRef(false);
  const hasThreadRef = useRef(Boolean(thread));
  const reqGenRef = useRef(0);
  const onUpdatedRef = useRef(onUpdated);
  onUpdatedRef.current = onUpdated;
  const onMarkSeenRef = useRef(onMarkSeen);
  onMarkSeenRef.current = onMarkSeen;
  const onCreatedAskRef = useRef(onCreatedAsk);
  onCreatedAskRef.current = onCreatedAsk;
  const onDeletedAskRef = useRef(onDeletedAsk);
  onDeletedAskRef.current = onDeletedAsk;
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const narrowRef = useRef(narrow);
  narrowRef.current = narrow;

  const isNewMode = askId === null;
  const messages = isNewMode ? [] : (thread?.messages ?? []);
  const streaming = messages.some((m) => m.status === 'streaming');
  const wasStreamingRef = useRef(streaming);

  // Reset transient state when switching to another project or Ask-the-Project thread (or blank new mode).
  useEffect(() => {
    const seeded =
      askId === null
        ? null
        : seededThreadRef.current && seededThreadRef.current.id === askId && seededThreadRef.current.groupId === groupId
          ? seededThreadRef.current
          : initialThreadRef.current && initialThreadRef.current.id === askId && initialThreadRef.current.groupId === groupId
            ? initialThreadRef.current
            : undefined;
    seededThreadRef.current = null;
    reqGenRef.current += 1;
    sendingRef.current = false;
    hasThreadRef.current = Boolean(seeded);
    setThread(seeded);
    setLoadError('');
    setError('');
    setDraft('');
    setFiles([]);
    setSending(false);
    setStopping(false);
    setDeleting(false);
    setSendingRouteKey(null);
    setSendingAdjustKey(null);
    setSendingRelayKey(null);
    wasStreamingRef.current = Boolean(seeded?.messages.some((m) => m.status === 'streaming'));
  }, [groupId, askId]);

  // Notify the project board whenever a live streaming answer transitions to a terminal state
  // (derived from merged `thread` state so stale reconnect snapshots or out-of-order POST responses
  // can never swallow or spuriously trigger a refresh).
  useEffect(() => {
    if (wasStreamingRef.current && !streaming) onUpdatedRef.current();
    wasStreamingRef.current = streaming;
  }, [streaming]);

  // Mark the viewed thread as seen once loaded in a terminal state so cross-reload unread dots clear immediately.
  useEffect(() => {
    if (!thread || streaming) return;
    onMarkSeenRef.current?.(thread.updatedAt);
  }, [thread?.id, thread?.updatedAt, streaming]);

  // Stop TTS if an edit-and-resend removes the message currently being read aloud.
  useEffect(() => {
    if (!thread || !askId) return;
    const prefix = `project-ask:${askId}:`;
    const activeSource = ttsPlayer.getSnapshot().current?.sourceId;
    if (activeSource?.startsWith(prefix)) {
      const msgId = activeSource.slice(prefix.length);
      if (!thread.messages.some((m) => m.id === msgId)) ttsPlayer.stop();
    }
  }, [thread, askId]);

  // Stream live updates (initial snapshot, incremental answer text deltas, and completion/error/stop)
  // over authenticated SSE while viewing a persisted thread, reconnecting with bounded backoff on transient drops.
  useEffect(() => {
    if (!askId) return;
    const gen = reqGenRef.current;
    let alive = true;
    const controller = new AbortController();
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let retries = 0;

    const applyEvent = (ev: ProjectAskStreamEvent) => {
      if (!alive || reqGenRef.current !== gen) return;
      if (ev.type === 'thread') {
        hasThreadRef.current = true;
        setThread((prev) => mergeProjectAskThread(prev, ev.thread));
        setLoadError('');
      } else if (ev.type === 'delta') {
        setThread((prev) => applyProjectAskDelta(prev, ev.messageId, ev.text));
      }
    };

    const connect = async () => {
      try {
        const res = await api.projectAskEvents(groupId, askId, controller.signal);
        retries = 0;
        const reader = res.body?.getReader();
        if (!reader) {
          const loaded = await api.projectAskThread(groupId, askId, controller.signal);
          if (!alive || controller.signal.aborted || reqGenRef.current !== gen) return;
          applyEvent({ type: 'thread', thread: loaded });
          return;
        }
        const decoder = new TextDecoder();
        let buffer = '';
        while (alive && !controller.signal.aborted && reqGenRef.current === gen) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const { messages: chunks, rest } = sseMessages(buffer);
          buffer = rest;
          for (const raw of chunks) {
            try {
              const ev = JSON.parse(raw) as ProjectAskStreamEvent;
              if (ev && (ev.type === 'thread' || ev.type === 'delta')) applyEvent(ev);
            } catch {
              /* ignore malformed event */
            }
          }
        }
      } catch (err) {
        if (!alive || controller.signal.aborted || reqGenRef.current !== gen) return;
        const status = err instanceof ApiError ? err.status : (err as { status?: number }).status;
        if (status === 404 || status === 409) {
          setThread(null);
          return;
        }
        if (!hasThreadRef.current) setLoadError(err instanceof Error ? err.message : String(err));
        if (status === 401 || status === 403) return;
        retries += 1;
      }
      if (alive && !controller.signal.aborted && reqGenRef.current === gen) {
        const delay = retries <= 1 ? ASK_RECONNECT_MS : retries === 2 ? 2000 : 5000;
        reconnectTimer = setTimeout(() => void connect(), delay);
      }
    };

    void connect();
    return () => {
      alive = false;
      clearTimeout(reconnectTimer);
      controller.abort();
    };
  }, [groupId, askId, retrySeq]);

  // Auto-resize follow-up textarea cleanly (identical to SideFollowUpPanel).
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    if (draft) el.style.height = `${Math.min(144, el.scrollHeight)}px`;
  }, [draft]);

  // Keep latest message visible as answers and recovery notices arrive.
  const lastMsg = messages.at(-1);
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length, lastMsg?.text.length, lastMsg?.notices?.length, lastMsg?.status]);

  const liveById = useMemo(() => new Map(threads.map((th) => [th.id, th])), [threads]);
  const linkedById = useMemo(() => new Map(linkedProjects.map((lp) => [lp.projectId, lp])), [linkedProjects]);
  const leadProvider = thread?.leadProvider ?? 'claude';
  const leadName = t.taskGroup.toLead;
  const providerTag = thread?.leadName || providerLabel(leadProvider);
  const firstUser = messages.find((m) => m.role === 'user');
  const firstQuestion = firstUser?.text.trim() || firstUser?.attachments?.map((a) => a.name).join(', ') || '';
  const questionExcerpt = useMemo(() => clip(plainLine(firstQuestion), 160), [firstQuestion]);

  const profileTarget = useMemo(
    () => ({
      provider: leadProvider,
      name: leadName,
      role: k.leadRole,
      isLead: true,
    }),
    [leadProvider, leadName, k.leadRole],
  );

  const busy = sending || stopping || deleting || streaming;
  const composerAvailable = isNewMode || Boolean(thread);
  const canSubmit = (Boolean(draft.trim()) || files.length > 0) && !busy && composerAvailable;

  // Focus the composer on desktop once available (both in blank mode and after a persisted thread loads).
  useEffect(() => {
    if (!composerAvailable || narrowRef.current) return;
    const frame = requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [groupId, askId, composerAvailable]);

  const insertVoice = (spoken: string) => {
    const el = inputRef.current;
    const from = el?.selectionStart ?? draftRef.current.length;
    const to = el?.selectionEnd ?? from;
    const next = insertTranscript(draftRef.current, from, to, spoken);
    const bounded = next.text.slice(0, PROJECT_ASK_LIMITS.questionChars);
    setDraft(bounded);
    setError('');
    requestAnimationFrame(() => {
      el?.focus({ preventScroll: true });
      const pos = Math.min(next.caret, bounded.length);
      el?.setSelectionRange(pos, pos);
    });
  };

  const submit = async (overrideQuestion?: string) => {
    const text = (overrideQuestion ?? draft).trim();
    const useFiles = overrideQuestion === undefined ? files : [];
    if ((!text && !useFiles.length) || busy || sendingRef.current || !composerAvailable) return;
    const gen = reqGenRef.current;
    sendingRef.current = true;
    setError('');
    setSending(true);
    try {
      const uploads = useFiles.length ? await readUploads(useFiles, t.composer.readFailed) : undefined;
      const res = await api.askProject(groupId, text, isNewMode ? undefined : thread?.id, uploads);
      if (reqGenRef.current !== gen) return;
      hasThreadRef.current = true;
      setThread((prev) => mergeProjectAskThread(prev, res.thread));
      if (overrideQuestion === undefined) {
        setDraft('');
        setFiles([]);
      }
      if (isNewMode) {
        seededThreadRef.current = res.thread;
        onCreatedAskRef.current?.(res.thread);
      }
      onUpdatedRef.current();
    } catch (e) {
      if (reqGenRef.current !== gen) return;
      setError((e as Error).message);
    } finally {
      if (reqGenRef.current === gen) {
        sendingRef.current = false;
        setSending(false);
      }
    }
  };

  const editMessage = async (messageId: string, question: string): Promise<boolean> => {
    if (!thread) return false;
    const text = question.trim();
    const hasFiles = Boolean(messages.find((m) => m.id === messageId)?.attachments?.length);
    if ((!text && !hasFiles) || busy || sendingRef.current) return false;
    const gen = reqGenRef.current;
    sendingRef.current = true;
    setError('');
    setSending(true);
    try {
      const updated = await api.editProjectAsk(groupId, thread.id, messageId, text);
      if (reqGenRef.current !== gen) return false;
      hasThreadRef.current = true;
      setThread((prev) => mergeProjectAskThread(prev, updated));
      onUpdatedRef.current();
      return true;
    } catch (e) {
      if (reqGenRef.current === gen) setError((e as Error).message);
      return false;
    } finally {
      if (reqGenRef.current === gen) {
        sendingRef.current = false;
        setSending(false);
      }
    }
  };

  const retryMessage = async (messageId: string): Promise<void> => {
    if (!thread || busy || sendingRef.current) return;
    const gen = reqGenRef.current;
    sendingRef.current = true;
    setError('');
    setSending(true);
    try {
      const updated = await api.retryProjectAsk(groupId, thread.id, messageId);
      if (reqGenRef.current !== gen) return;
      hasThreadRef.current = true;
      setThread((prev) => mergeProjectAskThread(prev, updated));
      onUpdatedRef.current();
    } catch (e) {
      if (reqGenRef.current === gen) setError((e as Error).message);
    } finally {
      if (reqGenRef.current === gen) {
        sendingRef.current = false;
        setSending(false);
      }
    }
  };

  const stop = async () => {
    if (!thread || stopping) return;
    const gen = reqGenRef.current;
    setStopping(true);
    setError('');
    try {
      const updated = await api.stopProjectAsk(groupId, thread.id);
      if (reqGenRef.current !== gen) return;
      hasThreadRef.current = true;
      setThread((prev) => mergeProjectAskThread(prev, updated));
      onUpdatedRef.current();
    } catch (e) {
      if (reqGenRef.current !== gen) return;
      setError((e as Error).message);
    } finally {
      if (reqGenRef.current === gen) setStopping(false);
    }
  };

  const deleteThread = async () => {
    if (!thread || deleting) return;
    if (!confirm(k.confirmDeleteThread)) return;
    const targetId = thread.id;
    const gen = reqGenRef.current;
    setDeleting(true);
    setError('');
    if (ttsSnap.current?.sourceId?.startsWith(`project-ask:${targetId}:`)) ttsPlayer.stop();
    try {
      await api.deleteProjectAsk(groupId, targetId);
      if (reqGenRef.current !== gen) return;
      onDeletedAskRef.current?.(targetId);
      onUpdatedRef.current();
    } catch (e) {
      if (reqGenRef.current !== gen) return;
      setError((e as Error).message);
    } finally {
      if (reqGenRef.current === gen) setDeleting(false);
    }
  };

  const adjustmentBusyOrRetry = Boolean(
    adjustmentPlan && (adjustmentPlan.state === 'planning' || adjustmentPlan.state === 'applying' || Boolean(adjustmentPlan.retryIds)),
  );

  const sendRoute = async (key: string, task: ProjectAskSuggestedTask) => {
    const live = liveById.get(task.threadId);
    if (sendingRouteKey || routedKeys.has(key) || !askRouteWakesTask(true, Boolean(live), live?.role === 'discovery')) return;
    const gen = reqGenRef.current;
    setSendingRouteKey(key);
    setError('');
    try {
      const res = await onRoute(task);
      if (res.ok) onMarkRouted(key);
      else if (reqGenRef.current === gen) setError(res.error || t.taskGroup.failed(k.routeTo(task.title)));
    } finally {
      if (reqGenRef.current === gen) setSendingRouteKey(null);
    }
  };

  const requestAdjustment = async (key: string, adjustment: ProjectAskSuggestedAdjustment) => {
    if (
      sendingAdjustKey ||
      requestedAdjustmentKeys.has(key) ||
      clarificationPending ||
      !askAdjustmentStartsReview(true, Boolean(adjustment.request.trim()), adjustmentBusyOrRetry)
    ) {
      return;
    }
    const gen = reqGenRef.current;
    setSendingAdjustKey(key);
    setError('');
    try {
      const res = await onRequestAdjustment(adjustment.request);
      if (res.ok) {
        onMarkAdjustmentRequested(key);
        if (reqGenRef.current === gen && narrowRef.current) onClose();
      } else if (reqGenRef.current === gen) {
        setError(res.error || t.taskGroup.failed(k.requestAdjustment));
      }
    } finally {
      if (reqGenRef.current === gen) setSendingAdjustKey(null);
    }
  };

  const sendSuggestedRelay = async (key: string, relay: ProjectAskSuggestedRelay) => {
    const linked = linkedById.has(relay.targetGroupId);
    if (!onSendRelay || sendingRelayKey || sentRelayKeys?.has(key) || !askRelayDispatches(true, linked, Boolean(relay.message.trim()))) {
      return;
    }
    const gen = reqGenRef.current;
    setSendingRelayKey(key);
    setError('');
    try {
      const res = await onSendRelay(relay);
      if (res.ok) onMarkRelaySent?.(key);
      else if (reqGenRef.current === gen) {
        setError(res.error || t.taskGroup.failed(k.sendRelay(t.taskGroup.crossProject.intentShort[relay.intent], relay.targetGroupName)));
      }
    } finally {
      if (reqGenRef.current === gen) setSendingRelayKey(null);
    }
  };

  const jumpToMessage = () => {
    if (!thread) return;
    if (narrow) onClose();
    onJumpMessage(thread.messageId);
  };

  return (
    <>
      {!narrow && onResize && (
        <PanelDivider panel={panelRef} onResize={onResize} label={t.appPreview.resize} title={t.appPreview.resizeTitle} />
      )}
      <aside
        ref={panelRef}
        className="app-preview side-follow-up-panel project-ask-side-panel"
        role={narrow ? 'dialog' : 'region'}
        aria-modal={narrow || undefined}
        aria-label={k.panelTitle}
        tabIndex={-1}
        style={{ ['--accent' as string]: providerColor(leadProvider) }}
      >
        <header className="side-follow-up-head">
          <div className="side-follow-up-identity">
            <MemberAvatarButton target={profileTarget} className="side-follow-up-avatar-btn" avatarClassName="side-follow-up-avatar" />
            <MemberIdentity target={profileTarget} at={false} showAvatar={false} className="ellipsis side-followup-identity" />
          </div>
          <div className="side-follow-up-head-actions project-ask-head-actions">
            {!isNewMode && thread && (
              <button
                type="button"
                className="icon-button danger project-ask-delete-btn"
                aria-label={k.deleteThread}
                title={k.deleteThread}
                disabled={deleting}
                onClick={() => void deleteThread()}
              >
                <TrashIcon size={15} />
              </button>
            )}
            {!isNewMode && onSelectAsk && (
              <button
                type="button"
                className="ghost small-button project-ask-new-btn"
                title={k.newQuestionTitle}
                onClick={() => onSelectAsk(null)}
              >
                <PlusIcon size={13} /> {k.newQuestion}
              </button>
            )}
            <DialogClose onClick={onClose} />
          </div>
          <div className="side-follow-up-head-meta">
            {thread && <span className="provider-tag">{providerTag}</span>}
            <span className="task-tag">{k.readOnlyBadge}</span>
            <span className="side-follow-up-privacy">{k.sideSubtitle(projectName)}</span>
          </div>
        </header>

        {onSelectAsk && (askThreads.length > 1 || (askThreads.length === 1 && isNewMode)) && (
          <div className="project-ask-history" role="navigation" aria-label={k.historyLabel}>
            {askThreads.map((item) => {
              const active = !isNewMode && item.threadId === askId;
              const label = clip(plainLine(item.question), 28) || k.panelTitle;
              return (
                <button
                  key={item.threadId}
                  type="button"
                  className={`project-ask-history-pill${active ? ' active' : ''}${item.unread && !active ? ' unread' : ''}`}
                  aria-current={active ? 'true' : undefined}
                  title={item.question || label}
                  onClick={() => onSelectAsk(item.threadId)}
                >
                  {item.status === 'streaming' ? (
                    <LogoSpinner size={12} />
                  ) : item.unread && !active ? (
                    <span
                      className={`status-dot ${item.status === 'error' ? 'error' : 'unread'} project-ask-pill-dot`}
                      aria-hidden="true"
                    />
                  ) : null}
                  <span className="project-ask-pill-text">{label}</span>
                  {item.turns > 1 && <span className="project-ask-pill-turns">· {item.turns}</span>}
                </button>
              );
            })}
          </div>
        )}

        {!isNewMode && thread && (
          <div className="side-follow-up-context message">
            <div className="side-follow-up-context-head">
              <span className="side-follow-up-context-label">{k.contextLabel}</span>
              <button type="button" className="link-button side-follow-up-jump" onClick={jumpToMessage}>
                {k.showInMessages}
              </button>
            </div>
            {questionExcerpt && <p className="side-follow-up-excerpt">{questionExcerpt}</p>}
          </div>
        )}

        <div className="side-follow-up-messages" ref={listRef}>
          {isNewMode ? (
            <div className="lead-ask-welcome project-ask-welcome">
              <p className="lead-ask-intro-text muted small">{k.panelWelcome}</p>
              {starters.length > 0 && (
                <div className="lead-ask-starters">
                  {starters.map((starter) => (
                    <button
                      key={starter.label}
                      type="button"
                      className="lead-ask-starter"
                      disabled={busy}
                      onClick={() => void submit(starter.prompt)}
                    >
                      <SparkleIcon size={15} />
                      <span>{starter.label}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : thread === undefined && loadError ? (
            <div className="task-history-error">
              <span className="group-error" role="alert">
                {loadError}
              </span>
              <button
                type="button"
                className="ghost small-button"
                onClick={() => {
                  setLoadError('');
                  setRetrySeq((n) => n + 1);
                }}
              >
                {t.dialogs.retry}
              </button>
            </div>
          ) : thread === undefined ? (
            <Loading />
          ) : thread === null ? (
            <p className="side-follow-up-empty">{t.taskGroup.messageSearch.expired}</p>
          ) : (
            messages.map((m) =>
              m.role === 'user' ? (
                <ProjectAskUserMessage
                  key={m.id}
                  groupId={groupId}
                  askId={thread.id}
                  m={m}
                  canEdit={!busy && Boolean(thread)}
                  onResend={editMessage}
                />
              ) : (
                <div key={m.id} className="side-follow-up-msg agent">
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
                    <div className="typing project-ask-typing" role="status" aria-live="polite" aria-label={k.asking}>
                      <LogoSpinner size={16} />
                      <span className="muted small">{k.asking}</span>
                    </div>
                  ) : null}
                  {m.status === 'streaming' && m.text && (
                    <div className="typing" role="status" aria-live="polite" aria-label={k.asking}>
                      <LogoSpinner size={14} />
                    </div>
                  )}
                  {m.status === 'error' && <div className="msg-error">⚠ {m.error}</div>}
                  {m.status === 'aborted' && <p className="muted small">{s.stopped}</p>}
                  {(m.status === 'error' || m.status === 'aborted') && !busy && (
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
                  {m.suggestedTasks && m.suggestedTasks.length > 0 && (
                    <div className="project-ask-routes">
                      <p className="project-ask-routes-title small muted">{k.suggestedTitle}</p>
                      <ul className="project-ask-route-list">
                        {m.suggestedTasks.map((task) => {
                          const key = `${m.id}:${task.threadId}`;
                          const sent = routedKeys.has(key);
                          const routeBusy = sendingRouteKey === key;
                          const live = liveById.get(task.threadId);
                          const routable = askRouteWakesTask(true, Boolean(live), live?.role === 'discovery');
                          return (
                            <li key={task.threadId} className="project-ask-route-item">
                              <div className="project-ask-route-head">
                                {!routable ? (
                                  <span className="project-ask-route-gone">{task.title}</span>
                                ) : (
                                  <a className="task-inline-link" href={hashFor({ page: 'chat', id: task.threadId })}>
                                    <span className="task-link-text">{task.title}</span>
                                    <span className="task-link-icon" aria-hidden="true">
                                      <ArrowUpRightIcon size={13} />
                                    </span>
                                  </a>
                                )}
                                {task.reason && <span className="muted small project-ask-route-reason">{task.reason}</span>}
                              </div>
                              <blockquote className="project-ask-followup small">{task.followUp}</blockquote>
                              <div className="project-ask-route-actions">
                                {!routable ? (
                                  <span className="muted small">{k.taskGone}</span>
                                ) : (
                                  <button
                                    type="button"
                                    className="ghost small-button"
                                    disabled={sent || sendingRouteKey !== null}
                                    onClick={() => void sendRoute(key, task)}
                                  >
                                    {sent ? k.routed(task.title) : routeBusy ? t.common.loading : k.routeTo(task.title)}
                                  </button>
                                )}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}
                  {m.suggestedAdjustment && (
                    <div className="project-ask-routes project-ask-adjustment">
                      <p className="project-ask-routes-title small muted">{k.suggestedAdjustmentTitle}</p>
                      <div className="project-ask-route-item">
                        {m.suggestedAdjustment.reason && (
                          <span className="muted small project-ask-route-reason">{m.suggestedAdjustment.reason}</span>
                        )}
                        <blockquote className="project-ask-followup small">{m.suggestedAdjustment.request}</blockquote>
                        <div className="project-ask-route-actions">
                          {(() => {
                            const key = `${m.id}:adjust`;
                            const sent = requestedAdjustmentKeys.has(key);
                            const adjustBusy = sendingAdjustKey === key;
                            return (
                              <>
                                <button
                                  type="button"
                                  className="ghost small-button"
                                  disabled={
                                    sent ||
                                    sendingAdjustKey !== null ||
                                    clarificationPending ||
                                    !askAdjustmentStartsReview(true, Boolean(m.suggestedAdjustment.request.trim()), adjustmentBusyOrRetry)
                                  }
                                  onClick={() => void requestAdjustment(key, m.suggestedAdjustment!)}
                                >
                                  {sent ? k.adjustmentRequested : adjustBusy ? t.common.loading : k.requestAdjustment}
                                </button>
                                {!sent && clarificationPending && (
                                  <span className="muted small">{t.taskGroup.discovery.planBlockedByClarify}</span>
                                )}
                                {!sent && !clarificationPending && adjustmentBusyOrRetry && (
                                  <span className="muted small">{k.adjustmentBusy}</span>
                                )}
                              </>
                            );
                          })()}
                        </div>
                      </div>
                    </div>
                  )}
                  {m.suggestedRelays && m.suggestedRelays.length > 0 && onSendRelay && (
                    <div className="project-ask-routes project-ask-relays">
                      <p className="project-ask-routes-title small muted">{k.suggestedRelaysTitle}</p>
                      <ul className="project-ask-route-list">
                        {m.suggestedRelays.map((relay) => {
                          const key = `${m.id}:relay:${relay.targetGroupId}:${relay.intent}`;
                          const sent = Boolean(sentRelayKeys?.has(key));
                          const relayBusy = sendingRelayKey === key;
                          const linked = linkedById.has(relay.targetGroupId);
                          const canSend = askRelayDispatches(true, linked, Boolean(relay.message.trim()));
                          const intentShort = t.taskGroup.crossProject.intentShort[relay.intent];
                          return (
                            <li key={`${relay.targetGroupId}:${relay.intent}`} className="project-ask-route-item">
                              <div className="project-ask-route-head">
                                {!linked ? (
                                  <span className="project-ask-route-gone">{relay.targetGroupName}</span>
                                ) : (
                                  <a
                                    className="task-inline-link"
                                    href={`#/task/${encodeURIComponent(relay.targetGroupId)}`}
                                    onClick={() => {
                                      if (narrow) onClose();
                                    }}
                                  >
                                    <span className="task-link-text">{relay.targetGroupName}</span>
                                    <span className="task-link-icon" aria-hidden="true">
                                      <ArrowUpRightIcon size={13} />
                                    </span>
                                  </a>
                                )}
                                <span className="xp-badge">{intentShort}</span>
                                {relay.reason && <span className="muted small project-ask-route-reason">{relay.reason}</span>}
                              </div>
                              <blockquote className="project-ask-followup small">{relay.message}</blockquote>
                              {relay.intent === 'request' && !sent && linked && (
                                <p className="muted small" style={{ margin: '0 0 6px' }}>
                                  {k.relayRequestNotice}
                                </p>
                              )}
                              <div className="project-ask-route-actions">
                                {!linked ? (
                                  <span className="muted small">{k.relayTargetUnlinked}</span>
                                ) : (
                                  <button
                                    type="button"
                                    className={sent ? 'ghost small-button' : 'primary small-button'}
                                    disabled={sent || sendingRelayKey !== null || !canSend}
                                    onClick={() => void sendSuggestedRelay(key, relay)}
                                  >
                                    {sent
                                      ? k.relaySent(relay.targetGroupName)
                                      : relayBusy
                                        ? t.common.loading
                                        : k.sendRelay(intentShort, relay.targetGroupName)}
                                  </button>
                                )}
                              </div>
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
                          {(() => {
                            const sourceId = `project-ask:${askId}:${m.id}`;
                            const speaking = ttsSnap.current?.sourceId === sourceId && ttsSnap.state !== 'idle';
                            return (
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
                                    speakerName: leadName,
                                    provider: leadProvider,
                                    lang,
                                  })
                                }
                              >
                                {speaking ? <StopSquareIcon size={15} /> : <SpeakerIcon size={16} />}
                              </button>
                            );
                          })()}
                        </>
                      )}
                      {hasSideFollowUpMeta(m.meta) && <span className="msg-meta">{formatSideFollowUpMeta(m.meta, t.message)}</span>}
                    </div>
                  )}
                </div>
              ),
            )
          )}
        </div>

        <footer className={`side-follow-up-composer${dragging ? ' dragging' : ''}`} {...(composerAvailable ? dropZone : {})}>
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
          {composerAvailable && (
            <div className={`side-follow-up-input-box${dragging ? ' dragging' : ''}`}>
              <AttachmentTray files={files} removeFile={removeFile} />
              <div className="side-follow-up-input-row">
                <AttachmentPicker addFiles={addFiles} onNotice={setError} />
                <textarea
                  ref={inputRef}
                  rows={1}
                  value={draft}
                  maxLength={PROJECT_ASK_LIMITS.questionChars}
                  readOnly={sending}
                  placeholder={isNewMode ? k.placeholder : k.followUpPlaceholder}
                  aria-label={isNewMode ? k.placeholder : k.followUpPlaceholder}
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
                  <VoiceButton onText={insertVoice} onError={setError} />
                  {streaming ? (
                    <button
                      type="button"
                      className="danger side-follow-up-send"
                      disabled={stopping}
                      aria-label={s.stop}
                      title={s.stop}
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
                      aria-label={s.send}
                      title={s.send}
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
          )}
        </footer>
      </aside>
    </>
  );
}

/** One user question inside the Ask-the-Project panel, with copy, attachment preview/download, and inline edit-and-resend. */
function ProjectAskUserMessage({
  groupId,
  askId,
  m,
  canEdit,
  onResend,
}: {
  groupId: string;
  askId: string;
  m: ProjectAskMessage;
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
          {m.attachments?.length ? <ProjectAskAttachments groupId={groupId} askId={askId} files={m.attachments} /> : null}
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
          <ProjectAskAttachments groupId={groupId} askId={askId} files={m.attachments} />
        </div>
      ) : null}
      <div className="edit-box side-follow-up-edit-box" onKeyDown={onBoxKeyDown}>
        <textarea
          ref={ref}
          value={draft}
          maxLength={PROJECT_ASK_LIMITS.questionChars}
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

/** Files, folders, and inline images attached to a user's Ask-the-Project message. */
export function ProjectAskAttachments({
  groupId,
  askId,
  files,
}: {
  groupId: string;
  askId: string;
  files: NonNullable<ProjectAskMessage['attachments']>;
}) {
  const t = useT();
  const images = files.filter((f) => isInlineImage(f.mimeType));
  const others = files.filter((f) => !isInlineImage(f.mimeType));
  return (
    <div className="msg-attachments">
      {images.length > 0 && (
        <div className="msg-images">
          {images.map((f) => (
            <a
              key={f.id}
              href={api.projectAskAttachmentUrl(groupId, askId, f.id)}
              target="_blank"
              rel="noreferrer"
              title={t.message.openImage(f.name)}
            >
              <img src={api.projectAskAttachmentUrl(groupId, askId, f.id)} alt={f.name} loading="lazy" />
            </a>
          ))}
        </div>
      )}
      {others.map((f) =>
        isFolderAttachment(f) ? (
          <a
            key={f.id}
            className="file-chip"
            href={api.projectAskAttachmentUrl(groupId, askId, f.id)}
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
            href={api.projectAskAttachmentUrl(groupId, askId, f.id)}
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
