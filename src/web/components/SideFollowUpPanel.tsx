import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  LEAD_SKILL_AGENT_ID,
  providerLabel,
  isFolderAttachment,
  isInlineImage,
  type AgentConfig,
  type ChatMessage,
  type SideFollowUpMessage,
  type SideFollowUpThread,
} from '../../shared/types';
import { sideFollowUpQuestionCount, sideFollowUpReplyStepCounts } from '../../shared/sideFollowUp';
import { buildPlainExplainPrompt } from '../../shared/communication';
import { api } from '../api';
import { enterSends, isImeComposing, isTouchScreen } from '../chat';
import { messageText, speaker } from '../copy';
import { useI18n, useT } from '../i18n';
import { clip, plainLine } from '../plainText';
import { revealMessage, revealQuote, replyElementId, unfoldReply } from '../review';
import { prefersReducedMotion, scrollInContainer } from '../scroll';
import {
  formatSideFollowUpMeta,
  hasSideFollowUpMeta,
  resolveSideFollowUpThread,
  threadsForMessage,
  type SideFollowUpTarget,
} from '../sideFollowUp';
import { ttsPlayer } from '../ttsPlayer';
import { useTtsSnapshot } from '../useTts';
import { providerColor, formatBytes, modelSummary } from '../util';
import { MemberAvatarButton, MemberIdentity } from './MemberAvatar';
import { insertTranscript } from '../voice';
import { CopyButton } from './CopyButton';
import { DialogClose } from './DialogShell';
import { CopyIcon, FolderIcon, FollowUpIcon, PaperclipIcon, PencilIcon, RetryIcon, SpeakerIcon, StopSquareIcon } from './icons';
import { LogoSpinner } from './Logo';
import { Markdown } from './Markdown';
import { AttachmentPicker, AttachmentTray, readUploads, useMessageFiles, type PendingFile } from './MessageFiles';
import { PanelDivider } from './PanelDivider';
import { VoiceButton } from './VoiceInput';
import { useDialog } from './useDialog';

interface Props {
  convId: string;
  target: SideFollowUpTarget;
  reply: ChatMessage;
  agents: AgentConfig[];
  threads: readonly SideFollowUpThread[] | undefined;
  /** Whether a new question can be sent to this reply's author now (false for archived/removed members). */
  canSend: boolean;
  connected: boolean;
  onSelectTarget: (target: SideFollowUpTarget) => void;
  onResize?: (width: number | undefined, final: boolean) => void;
  onClose: () => void;
}

/**
 * Isolated side follow-up panel sharing the right-hand `.app-preview` slot (with `PanelDivider` on wide
 * screens and full-screen modal dialog below 1100px). Questions and answers here stay private to this
 * side thread and never enter the main conversation.
 */
export function SideFollowUpPanel({
  convId,
  target,
  reply,
  agents,
  threads,
  canSend,
  connected,
  onSelectTarget,
  onResize,
  onClose,
}: Props) {
  const { t, lang } = useI18n();
  const ttsSnap = useTtsSnapshot();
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

  const thread = useMemo(() => resolveSideFollowUpThread(threads, target), [threads, target]);
  const replyThreads = useMemo(() => threadsForMessage(threads, reply.id), [threads, reply.id]);

  const who = speaker(reply, agents);
  const agentId = reply.author.kind === 'agent' ? reply.author.agentId : '';
  const isLead = agentId === LEAD_SKILL_AGENT_ID;
  const name = thread?.agentName ?? who.name;
  const provider = thread?.provider ?? who.provider ?? 'claude';
  const kind = thread?.kind ?? target.kind;
  const quote = thread?.quote ?? (target.kind === 'selection' ? target.quote : undefined);
  const quoteOccurrence = thread?.quoteOccurrence ?? (target.kind === 'selection' ? target.quoteOccurrence : 0);
  const replyExcerpt = useMemo(() => clip(plainLine(messageText(reply)), 180), [reply]);
  const replySteps = useMemo(() => sideFollowUpReplyStepCounts(reply), [reply]);
  const hasReplySteps = replySteps.thoughts > 0 || replySteps.actions > 0;

  const messages = thread?.messages ?? [];
  const streaming = messages.some((m) => m.status === 'streaming');

  const [draft, setDraft] = useState('');
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [sending, setSending] = useState(false);
  const [resending, setResending] = useState(false);
  const sendingRef = useRef(false);
  const resendingRef = useRef(false);
  const [error, setError] = useState('');
  const { addFiles, removeFile, onPaste, dragging, dropZone } = useMessageFiles(files, setFiles, setError);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  // Clear stale error/files and focus composer when switching targets (desktop: focus input directly).
  const targetKey = `${target.messageId}:${target.threadId ?? ''}:${target.kind}:${target.kind === 'selection' ? `${target.quote}:${target.quoteOccurrence}` : ''}`;
  useEffect(() => {
    setError('');
    setFiles([]);
    if (!narrow && canSend) {
      requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    }
  }, [targetKey, narrow, canSend]);

  // Auto-resize textarea height cleanly. Empty, it stays one line at --side-control height so
  // text/placeholder stay vertically centered with adjacent buttons on both mouse and touch
  // (and Safari never counts a wrapped placeholder in scrollHeight).
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    if (draft) el.style.height = `${Math.min(144, el.scrollHeight)}px`;
  }, [draft, canSend]);

  // Keep the latest side follow-up answer and recovery notices visible as they arrive or stream.
  const lastMsg = messages.at(-1);
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length, lastMsg?.text.length, lastMsg?.notices?.length, lastMsg?.status]);

  const busy = sending || resending || streaming;
  const canSubmit = (Boolean(draft.trim()) || files.length > 0) && !busy && canSend && connected;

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

  const submit = async (overrideText?: string) => {
    const text = (overrideText ?? draft).trim();
    const useFiles = overrideText === undefined ? files : [];
    if ((!text && !useFiles.length) || busy || sendingRef.current || resendingRef.current || !canSend || !connected) return;
    sendingRef.current = true;
    setError('');
    setSending(true);
    try {
      const uploads = useFiles.length ? await readUploads(useFiles, t.composer.readFailed) : undefined;
      const res = await api.sendSideFollowUp(convId, {
        messageId: reply.id,
        text,
        ...(uploads?.length ? { attachments: uploads } : {}),
        ...(thread ? { threadId: thread.id } : {}),
        kind,
        ...(kind === 'selection' && quote ? { quote, quoteOccurrence } : {}),
      });
      if (overrideText === undefined) {
        setDraft('');
        setFiles([]);
      }
      // Bind target to the persisted threadId so subsequent turns stay pinned to this thread.
      if (!thread || target.threadId !== res.threadId || target.autoPrompt) {
        onSelectTarget(
          kind === 'selection' && quote
            ? { messageId: reply.id, kind: 'selection', quote, quoteOccurrence, threadId: res.threadId }
            : { messageId: reply.id, kind: 'message', threadId: res.threadId },
        );
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  // One-click plain-language explain entry points open this panel with `autoPrompt` + `autoKey`:
  // fire once per `autoKey` so the user gets an immediate private explanation without typing.
  const firedAutoKeyRef = useRef<number | null>(null);
  const submitRef = useRef(submit);
  submitRef.current = submit;
  useEffect(() => {
    const prompt = target.autoPrompt?.trim();
    const key = target.autoKey ?? 0;
    if (!prompt || firedAutoKeyRef.current === key || !canSend || !connected || busy || sendingRef.current) return;
    firedAutoKeyRef.current = key;
    void submitRef.current(prompt);
  }, [target.autoPrompt, target.autoKey, canSend, connected, busy]);

  const replyHasDecision = Boolean(reply.asked || reply.parts.some((p) => p.type === 'ui' && p.asks));

  const stop = async () => {
    if (!thread) return;
    setError('');
    try {
      await api.stopSideFollowUp(convId, thread.id);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const resend = async (sideMessageId: string, text: string): Promise<boolean> => {
    if (!thread || busy || sendingRef.current || resendingRef.current || !canSend || !connected) return false;
    resendingRef.current = true;
    setResending(true);
    setError('');
    try {
      await api.resendSideFollowUp(convId, thread.id, sideMessageId, text);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      resendingRef.current = false;
      setResending(false);
    }
  };

  const retryMessage = async (sideMessageId: string): Promise<void> => {
    if (!thread || busy || sendingRef.current || resendingRef.current || !canSend || !connected) return;
    resendingRef.current = true;
    setResending(true);
    setError('');
    try {
      await api.retrySideFollowUp(convId, thread.id, sideMessageId);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      resendingRef.current = false;
      setResending(false);
    }
  };

  const showInReply = () => {
    if (narrow) onClose();
    if (kind === 'selection' && thread) {
      const host = document.getElementById(replyElementId(reply.id));
      if (host) unfoldReply(host);
      const mark = host?.querySelector<HTMLElement>(`mark.side-follow-up-mark[data-thread-id="${CSS.escape(thread.id)}"]`);
      if (mark) {
        scrollInContainer(mark, { behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
        mark.classList.remove('flash');
        requestAnimationFrame(() => {
          mark.classList.add('flash');
          setTimeout(() => mark.classList.remove('flash'), 1600);
        });
        return;
      }
    }
    if (kind === 'selection' && quote) revealQuote(reply.id, quote);
    else revealMessage(replyElementId(reply.id));
  };

  const showSwitcher = replyThreads.all.length > 1 || (replyThreads.all.length === 1 && !thread);
  const matchedAgent = agents.find((a) => a.id === (reply.author.kind === 'agent' ? reply.author.agentId : ''));
  const agentRole = matchedAgent?.role ?? '';
  const profileTarget = useMemo(
    () => ({
      provider,
      name,
      role: agentRole,
      isLead,
      modelSummary: matchedAgent ? modelSummary(matchedAgent, t) || undefined : undefined,
    }),
    [provider, name, agentRole, isLead, matchedAgent, t],
  );

  return (
    <>
      {!narrow && onResize && (
        <PanelDivider panel={panelRef} onResize={onResize} label={t.appPreview.resize} title={t.appPreview.resizeTitle} />
      )}
      <aside
        ref={panelRef}
        className="app-preview side-follow-up-panel"
        role={narrow ? 'dialog' : 'region'}
        aria-modal={narrow || undefined}
        aria-label={s.panelTitle(name, isLead)}
        tabIndex={-1}
        style={{ ['--accent' as string]: providerColor(provider) }}
      >
        <header className="side-follow-up-head">
          <div className="side-follow-up-identity">
            <MemberAvatarButton target={profileTarget} className="side-follow-up-avatar-btn" avatarClassName="side-follow-up-avatar" />
            <MemberIdentity target={profileTarget} at={!isLead} showAvatar={false} className="ellipsis side-followup-identity" />
          </div>
          <DialogClose onClick={onClose} />
          <div className="side-follow-up-head-meta">
            <span className="provider-tag">{providerLabel(provider)}</span>
            <span className="side-follow-up-privacy">{s.privateNote}</span>
          </div>
        </header>

        {showSwitcher && (
          <nav className="side-follow-up-switcher" aria-label={s.panelTitle(name, isLead)}>
            {replyThreads.messageThread && (
              <button
                type="button"
                className={`side-follow-up-tab${thread?.id === replyThreads.messageThread.id ? ' on' : ''}`}
                aria-current={thread?.id === replyThreads.messageThread.id ? 'true' : undefined}
                onClick={() => onSelectTarget({ messageId: reply.id, kind: 'message', threadId: replyThreads.messageThread!.id })}
              >
                <FollowUpIcon size={13} />
                <span>{s.wholeReplyTab}</span>
                <span className="side-follow-up-tab-count">{sideFollowUpQuestionCount(replyThreads.messageThread)}</span>
              </button>
            )}
            {replyThreads.selectionThreads.map((th) => (
              <button
                key={th.id}
                type="button"
                className={`side-follow-up-tab${thread?.id === th.id ? ' on' : ''}`}
                aria-current={thread?.id === th.id ? 'true' : undefined}
                title={th.quote}
                onClick={() =>
                  onSelectTarget({
                    messageId: reply.id,
                    kind: 'selection',
                    quote: th.quote ?? '',
                    quoteOccurrence: th.quoteOccurrence ?? 0,
                    threadId: th.id,
                  })
                }
              >
                <span className="side-follow-up-tab-quote">“{clip(plainLine(th.quote ?? ''), 28)}”</span>
                <span className="side-follow-up-tab-count">{sideFollowUpQuestionCount(th)}</span>
              </button>
            ))}
          </nav>
        )}

        <div className={`side-follow-up-context ${kind}`}>
          <div className="side-follow-up-context-head">
            <span className="side-follow-up-context-label">{kind === 'selection' ? s.selectedText : s.aboutReply}</span>
            <button type="button" className="link-button side-follow-up-jump" onClick={showInReply}>
              {s.showInReply}
            </button>
          </div>
          {kind === 'selection' && quote ? (
            <blockquote className="side-follow-up-quote">{quote}</blockquote>
          ) : (
            <p className="side-follow-up-excerpt">{replyExcerpt}</p>
          )}
          {hasReplySteps && <p className="side-follow-up-steps-note">{s.stepsIncluded(replySteps.thoughts, replySteps.actions)}</p>}
        </div>

        <div className="side-follow-up-messages" ref={listRef}>
          {messages.length === 0 ? (
            <p className="side-follow-up-empty">{kind === 'selection' ? s.emptySelection(name, isLead) : s.emptyMessage(name, isLead)}</p>
          ) : (
            messages.map((m) =>
              m.role === 'user' ? (
                <SideUserMessage key={m.id} m={m} convId={convId} canEdit={canSend && connected && !busy} onResend={resend} />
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
                    <Markdown text={m.text} mediaBase={thread ? api.sideFollowUpMediaBase(convId, thread.id, m.id) : undefined} />
                  ) : m.status === 'streaming' ? (
                    <div className="typing" aria-label={s.thinking}>
                      <LogoSpinner size={16} />
                    </div>
                  ) : null}
                  {m.status === 'streaming' && m.text && (
                    <div className="typing" aria-label={s.thinking}>
                      <LogoSpinner size={14} />
                    </div>
                  )}
                  {m.status === 'error' && <div className="msg-error">⚠ {m.error}</div>}
                  {m.status === 'aborted' && <p className="muted small">{s.stopped}</p>}
                  {(m.status === 'error' || m.status === 'aborted') && !busy && canSend && connected && (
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
                  {m.status !== 'streaming' && (m.text || hasSideFollowUpMeta(m.meta)) && (
                    <div className="side-follow-up-msg-foot">
                      {m.text && (
                        <>
                          <CopyButton className="msg-action icon-action" iconOnly icon={<CopyIcon size={16} />} text={() => m.text} />
                          {(() => {
                            const sourceId = `side-follow-up:${thread?.id ?? 'new'}:${m.id}`;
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
                                    speakerKey: matchedAgent?.id || name,
                                    speakerName: name,
                                    provider,
                                    lang,
                                    conversationId: convId,
                                    messageId: reply.id,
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

        <footer className={`side-follow-up-composer${dragging ? ' dragging' : ''}`} {...(canSend ? dropZone : {})}>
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
          {!canSend ? (
            <p className="muted small side-follow-up-readonly">{s.memberUnavailable}</p>
          ) : (
            <>
              {messages.length === 0 && !busy && connected && (
                <div className="side-follow-up-starters" role="group" aria-label={s.quickStartersLabel}>
                  <button
                    type="button"
                    className="ghost small-button"
                    onClick={() => void submit(buildPlainExplainPrompt(lang, kind === 'selection' ? 'selection' : 'reply'))}
                  >
                    {kind === 'selection' ? s.explainSelection : s.explainReply}
                  </button>
                  {replyHasDecision && kind === 'message' && (
                    <button
                      type="button"
                      className="ghost small-button"
                      onClick={() => void submit(buildPlainExplainPrompt(lang, 'decision'))}
                    >
                      {s.explainDecision}
                    </button>
                  )}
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
                    disabled={!connected}
                    readOnly={sending}
                    placeholder={s.placeholder(name, isLead)}
                    aria-label={s.panelTitle(name, isLead)}
                    onChange={(e) => setDraft(e.target.value)}
                    onPaste={onPaste}
                    onKeyDown={(e) => {
                      if (isImeComposing(e)) return; // IME (注音/拼音) candidate selection
                      if (enterSends(e, isTouchScreen())) {
                        e.preventDefault();
                        void submit();
                      }
                    }}
                  />
                  <div className="side-follow-up-actions">
                    <VoiceButton onText={insertVoice} onError={setError} />
                    {streaming && thread ? (
                      <button
                        type="button"
                        className="danger side-follow-up-send"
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
            </>
          )}
        </footer>
      </aside>
    </>
  );
}

/** One user question inside the side follow-up panel, with copy and inline edit-and-resend. */
function SideUserMessage({
  m,
  convId,
  canEdit,
  onResend,
}: {
  m: SideFollowUpMessage;
  convId: string;
  canEdit: boolean;
  onResend: (sideMessageId: string, text: string) => Promise<boolean>;
}) {
  const t = useT();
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
          {m.attachments?.length ? <SideAttachments files={m.attachments} convId={convId} /> : null}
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
    if (isImeComposing(e)) return; // IME (注音/拼音) candidate selection
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopPropagation();
      if (!saving) setDraft(null);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeComposing(e)) return; // IME (注音/拼音) candidate selection
    if (enterSends(e, isTouchScreen())) {
      e.preventDefault();
      void submit();
    }
  };

  return (
    <div className="side-follow-up-msg user editing">
      {m.attachments?.length ? (
        <div className="side-follow-up-bubble">
          <SideAttachments files={m.attachments} convId={convId} />
        </div>
      ) : null}
      <div className="edit-box side-follow-up-edit-box" onKeyDown={onBoxKeyDown}>
        <textarea
          ref={ref}
          value={draft}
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

/** Files and inline images attached to a user's private side follow-up message. */
function SideAttachments({ files, convId }: { files: NonNullable<SideFollowUpMessage['attachments']>; convId: string }) {
  const t = useT();
  const images = files.filter((f) => isInlineImage(f.mimeType));
  const others = files.filter((f) => !isInlineImage(f.mimeType));
  return (
    <div className="msg-attachments">
      {images.length > 0 && (
        <div className="msg-images">
          {images.map((f) => (
            <a key={f.id} href={api.attachmentUrl(convId, f.id)} target="_blank" rel="noreferrer" title={t.message.openImage(f.name)}>
              <img src={api.attachmentUrl(convId, f.id)} alt={f.name} loading="lazy" />
            </a>
          ))}
        </div>
      )}
      {others.map((f) =>
        isFolderAttachment(f) ? (
          <a
            key={f.id}
            className="file-chip"
            href={api.attachmentUrl(convId, f.id)}
            download={`${f.name}.zip`}
            title={t.message.downloadFolder(f.name)}
          >
            <FolderIcon size={14} />
            <span className="ellipsis">{f.name}</span>
            <span className="muted">{t.composer.folderSize(f.files ?? 0, formatBytes(f.size))}</span>
          </a>
        ) : (
          <a key={f.id} className="file-chip" href={api.attachmentUrl(convId, f.id)} download={f.name} title={t.message.download(f.name)}>
            <PaperclipIcon size={14} />
            <span className="ellipsis">{f.name}</span>
            <span className="muted">{formatBytes(f.size)}</span>
          </a>
        ),
      )}
    </div>
  );
}
