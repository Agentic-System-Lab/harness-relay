import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { applyProjectAskDelta, askAdjustmentStartsReview, askRouteWakesTask, mergeProjectAskThread } from '../../shared/projectAsk';
import {
  PROJECT_ASK_LIMITS,
  providerLabel,
  type ProjectAdjustmentPlan,
  type ProjectAskStreamEvent,
  type ProjectAskSuggestedAdjustment,
  type ProjectAskSuggestedTask,
  type ProjectAskThread,
  type TaskThread,
} from '../../shared/types';
import { ApiError, api } from '../api';
import { sseMessages } from '../appPreview';
import { enterSends, isImeComposing, isTouchScreen } from '../chat';
import { useI18n } from '../i18n';
import { clip, plainLine } from '../plainText';
import { hashFor } from '../route';
import { formatSideFollowUpMeta, hasSideFollowUpMeta } from '../sideFollowUp';
import { ttsPlayer } from '../ttsPlayer';
import { useTtsSnapshot } from '../useTts';
import { providerColor } from '../util';
import { insertTranscript } from '../voice';
import { CopyButton } from './CopyButton';
import { DialogClose } from './DialogShell';
import { ArrowUpRightIcon, CopyIcon, SpeakerIcon, StopSquareIcon } from './icons';
import { Loading } from './Loading';
import { LogoSpinner } from './Logo';
import { Markdown } from './Markdown';
import { MemberAvatarButton, MemberIdentity } from './MemberAvatar';
import { PanelDivider } from './PanelDivider';
import { useDialog } from './useDialog';
import { VoiceButton } from './VoiceInput';

/** Initial reconnect delay when the Ask-the-Project SSE stream drops transiently. */
const ASK_RECONNECT_MS = 900;

interface Props {
  groupId: string;
  projectName: string;
  askId: string;
  threads: readonly Pick<TaskThread, 'id' | 'title' | 'role'>[];
  adjustmentPlan?: ProjectAdjustmentPlan;
  clarificationPending?: boolean;
  routedKeys: ReadonlySet<string>;
  onMarkRouted: (key: string) => void;
  onRoute: (task: ProjectAskSuggestedTask) => Promise<{ ok: true } | { ok: false; error?: string }>;
  requestedAdjustmentKeys: ReadonlySet<string>;
  onMarkAdjustmentRequested: (key: string) => void;
  onRequestAdjustment: (request: string) => Promise<{ ok: true } | { ok: false; error?: string }>;
  onJumpMessage: (messageId: string) => void;
  onUpdated: () => void;
  onResize?: (width: number | undefined, final: boolean) => void;
  onClose: () => void;
}

/**
 * Right-hand Ask-the-Project side panel sharing the `.app-preview` slot and reusing the `SideFollowUpPanel`
 * layout & controls (with `PanelDivider` on wide screens and full-screen modal dialog below 1100px).
 * Displays persisted background lead member answers opened from Project Messages, supports follow-up
 * questions inside the same thread, Stop cancellation, and explicit one-click routing to suggested tasks.
 */
export function ProjectAskPanel({
  groupId,
  projectName,
  askId,
  threads,
  adjustmentPlan,
  clarificationPending = false,
  routedKeys,
  onMarkRouted,
  onRoute,
  requestedAdjustmentKeys,
  onMarkAdjustmentRequested,
  onRequestAdjustment,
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

  const [thread, setThread] = useState<ProjectAskThread | null | undefined>(undefined);
  const [loadError, setLoadError] = useState('');
  const [retrySeq, setRetrySeq] = useState(0);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState('');
  const [sendingRouteKey, setSendingRouteKey] = useState<string | null>(null);
  const [sendingAdjustKey, setSendingAdjustKey] = useState<string | null>(null);
  const sendingRef = useRef(false);
  const hasThreadRef = useRef(false);
  const reqGenRef = useRef(0);
  const onUpdatedRef = useRef(onUpdated);
  onUpdatedRef.current = onUpdated;
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const narrowRef = useRef(narrow);
  narrowRef.current = narrow;

  const messages = thread?.messages ?? [];
  const streaming = messages.some((m) => m.status === 'streaming');
  const wasStreamingRef = useRef(false);

  // Reset transient state when switching to another project or Ask-the-Project thread.
  useEffect(() => {
    reqGenRef.current += 1;
    sendingRef.current = false;
    hasThreadRef.current = false;
    setThread(undefined);
    setLoadError('');
    setError('');
    setDraft('');
    setSending(false);
    setStopping(false);
    setSendingRouteKey(null);
    setSendingAdjustKey(null);
    wasStreamingRef.current = false;
    if (!narrowRef.current) {
      requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    }
  }, [groupId, askId]);

  // Notify the project board whenever a live streaming answer transitions to a terminal state
  // (derived from merged `thread` state so stale reconnect snapshots or out-of-order POST responses
  // can never swallow or spuriously trigger a refresh).
  useEffect(() => {
    if (wasStreamingRef.current && !streaming) onUpdatedRef.current();
    wasStreamingRef.current = streaming;
  }, [streaming]);

  // Stream live updates (initial snapshot, incremental answer text deltas, and completion/error/stop)
  // over authenticated SSE while the panel is open, reconnecting with bounded backoff on transient drops.
  useEffect(() => {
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

  // Keep latest message visible as answers arrive.
  const lastMsg = messages.at(-1);
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length, lastMsg?.text.length, lastMsg?.status]);

  const liveById = useMemo(() => new Map(threads.map((th) => [th.id, th])), [threads]);
  const leadProvider = thread?.leadProvider ?? 'claude';
  const leadName = t.taskGroup.toLead;
  const providerTag = thread?.leadName || providerLabel(leadProvider);
  const firstQuestion = messages.find((m) => m.role === 'user')?.text ?? '';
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

  const busy = sending || stopping || streaming;
  const canSubmit = Boolean(draft.trim()) && !busy && Boolean(thread);

  const insertVoice = (spoken: string) => {
    const el = inputRef.current;
    const from = el?.selectionStart ?? draftRef.current.length;
    const to = el?.selectionEnd ?? from;
    const next = insertTranscript(draftRef.current, from, to, spoken);
    setDraft(next.text);
    setError('');
    requestAnimationFrame(() => {
      el?.focus({ preventScroll: true });
      el?.setSelectionRange(next.caret, next.caret);
    });
  };

  const submit = async () => {
    const text = draft.trim();
    if (!text || busy || sendingRef.current || !thread) return;
    const gen = reqGenRef.current;
    sendingRef.current = true;
    setError('');
    setSending(true);
    try {
      const res = await api.askProject(groupId, text, thread.id);
      if (reqGenRef.current !== gen) return;
      hasThreadRef.current = true;
      setThread((prev) => mergeProjectAskThread(prev, res.thread));
      setDraft('');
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
            <div className="side-follow-up-titles">
              <div className="side-follow-up-title-row">
                <MemberIdentity target={profileTarget} at={false} showAvatar={false} className="ellipsis side-followup-identity" />
                {thread && <span className="provider-tag">{providerTag}</span>}
                <span className="task-tag">{k.readOnlyBadge}</span>
              </div>
              <span className="side-follow-up-privacy">{k.sideSubtitle(projectName)}</span>
            </div>
          </div>
          <DialogClose onClick={onClose} />
        </header>

        {thread && (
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
          {thread === undefined && loadError ? (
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
                <div key={m.id} className="side-follow-up-msg user">
                  <div className="side-follow-up-bubble">
                    <Markdown text={m.text} breaks />
                  </div>
                  {m.text && (
                    <div className="msg-actions side-follow-up-user-actions">
                      <CopyButton className="msg-action icon-action" iconOnly icon={<CopyIcon size={16} />} text={() => m.text} />
                    </div>
                  )}
                </div>
              ) : (
                <div key={m.id} className="side-follow-up-msg agent">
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

        <footer className="side-follow-up-composer">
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
          {thread && (
            <div className="side-follow-up-input-box">
              <div className="side-follow-up-input-row">
                <textarea
                  ref={inputRef}
                  rows={1}
                  value={draft}
                  maxLength={PROJECT_ASK_LIMITS.questionChars}
                  readOnly={sending}
                  placeholder={k.followUpPlaceholder}
                  aria-label={k.followUpPlaceholder}
                  onChange={(e) => setDraft(e.target.value)}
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
