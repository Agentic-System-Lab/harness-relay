import { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { WORKSPACE_ASK_LIMITS, type ConversationGroup, type ConversationSummary, type WorkspaceAskRoute } from '../../shared/types';
import { useI18n } from '../i18n';
import { revealItem, scrollToSection, settingsHref } from '../route';
import { prefersReducedMotion, scrollInContainer } from '../scroll';
import { ttsPlayer } from '../ttsPlayer';
import { useTtsSnapshot } from '../useTts';
import { insertTranscript } from '../voice';
import { resolveWorkspaceRoute, type WorkspaceAskEntry } from '../workspaceAsk';
import { DialogShell } from './DialogShell';
import {
  ArrowUpRightIcon,
  BellIcon,
  BoardIcon,
  ClockIcon,
  FollowUpIcon,
  PlusIcon,
  SettingsIcon,
  SparkleIcon,
  SpeakerIcon,
  StopSquareIcon,
} from './icons';
import { Loading } from './Loading';
import { LogoSpinner } from './Logo';
import { MetaText, hasMeta } from './MessageItem';
import { TtsPlaybackStrip } from './TtsPlaybackStrip';
import { VoiceButton } from './VoiceInput';

const Markdown = lazy(() => import('./Markdown').then((m) => ({ default: m.Markdown })));

const composing = (e: KeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229;
const opensElsewhere = (e: MouseEvent<HTMLAnchorElement>) => e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0;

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

/**
 * Global read-only Ask the Lead Member dialog (`POST /api/workspace/ask`):
 * lets the user ask (by text or voice) about anything in Harness Relay — how features work,
 * task/project/automation progress, or what needs their attention — and jump straight to verified
 * in-app destinations without mutating state or waking any task.
 */
export function LeadAskDialog({
  entries,
  initialDraft,
  restoreDraft,
  onDraftChange,
  asking,
  pendingQuestion,
  error,
  hasReadyMember = true,
  conversations,
  groups,
  onAsk,
  onStop,
  onClear,
  onOpenInbox,
  onOpenTour,
  onNavigated,
  onClose,
}: {
  entries: readonly WorkspaceAskEntry[];
  initialDraft: string;
  restoreDraft?: { seq: number; text: string };
  onDraftChange: (next: string) => void;
  asking: boolean;
  pendingQuestion?: string;
  error?: string;
  hasReadyMember?: boolean;
  conversations: readonly ConversationSummary[];
  groups: readonly ConversationGroup[];
  onAsk: (question: string) => void;
  onStop: () => void;
  onClear: () => void;
  onOpenInbox: () => void;
  onOpenTour: () => void;
  onNavigated: () => void;
  onClose: () => void;
}) {
  const { t, lang } = useI18n();
  const s = t.sidebar;
  const ttsSnap = useTtsSnapshot();
  const seenEntriesRef = useRef<Set<string>>(new Set(entries.map((e) => e.id)));
  const [draft, setDraft] = useState(initialDraft);
  const [voiceError, setVoiceError] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef(true);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const lastRestoreSeq = useRef(restoreDraft?.seq ?? 0);

  useEffect(() => {
    for (const entry of entries) {
      if (seenEntriesRef.current.has(entry.id)) continue;
      seenEntriesRef.current.add(entry.id);
      if (entry.answer.trim()) {
        ttsPlayer.enqueueAutoReadText({
          sourceId: `lead-ask:${entry.id}`,
          text: entry.answer,
          speakerKey: '__lead__',
          speakerName: t.tts.strip.leadSpeaker,
          provider: entry.provider,
          lang,
        });
      }
    }
  }, [entries, lang, t.tts.strip.leadSpeaker]);

  const updateDraft = (next: string) => {
    setDraft(next);
    onDraftChange(next);
  };

  useEffect(() => {
    if (!restoreDraft || restoreDraft.seq === lastRestoreSeq.current) return;
    lastRestoreSeq.current = restoreDraft.seq;
    setDraft(restoreDraft.text);
  }, [restoreDraft]);

  // Auto-grow the composer textarea smoothly as the user types or dictates.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
  }, [draft]);

  // Keep the latest entry's top (or the working indicator) visible without scrolling the question out of view.
  useEffect(() => {
    const el = scroller.current;
    if (!el || (!entries.length && !asking)) return;
    const behavior = prefersReducedMotion() ? 'auto' : 'smooth';
    if (asking) {
      el.scrollTo({ top: el.scrollHeight, behavior });
      return;
    }
    const last = el.querySelector<HTMLElement>('.lead-ask-entry:last-child');
    if (last) scrollInContainer(last, { block: 'start', behavior, container: el });
    else el.scrollTo({ top: el.scrollHeight, behavior });
  }, [entries.length, asking]);

  const submit = (question = draft) => {
    const clean = question.trim();
    if (!clean || asking) return;
    setVoiceError('');
    updateDraft('');
    onAsk(clean);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (composing(e)) return;
    if (e.key === 'Enter' && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      submit();
    }
  };

  const onVoiceText = (spoken: string) => {
    setVoiceError('');
    const el = box.current;
    const current = draftRef.current;
    const start = el?.selectionStart ?? current.length;
    const end = el?.selectionEnd ?? current.length;
    const { text, caret } = insertTranscript(current, start, end, spoken);
    const bounded = text.slice(0, WORKSPACE_ASK_LIMITS.questionChars);
    updateDraft(bounded);
    requestAnimationFrame(() => {
      if (!box.current) return;
      box.current.focus({ preventScroll: true });
      const pos = Math.min(caret, bounded.length);
      box.current.setSelectionRange(pos, pos);
    });
  };

  const handleLinkClick = (e: MouseEvent<HTMLAnchorElement>, resolved: ReturnType<typeof resolveWorkspaceRoute>) => {
    if (opensElsewhere(e)) return;
    restoreFocus.current = false;
    onNavigated();
    onClose();
    if (resolved.settingsItem) {
      const item = resolved.settingsItem;
      requestAnimationFrame(() => revealItem(item));
    } else if (resolved.settingsSection) {
      const section = resolved.settingsSection;
      requestAnimationFrame(() => scrollToSection(section, true));
    }
  };

  const handleActionClick = (action: 'inbox' | 'tour') => {
    restoreFocus.current = false;
    onNavigated();
    onClose();
    if (action === 'inbox') onOpenInbox();
    else onOpenTour();
  };

  const canClear = (entries.length > 0 || Boolean(error) || Boolean(voiceError)) && !asking;
  const noMembers = !hasReadyMember && entries.length === 0 && !asking;

  return (
    <DialogShell title={s.askLeadTitle} onClose={onClose} wide portal restoreFocus={restoreFocus} className="lead-ask-dialog">
      <div className="lead-ask-intro-row">
        <span className="task-tag">{s.askLeadReadOnly}</span>
        <p className="muted small lead-ask-intro-text">{s.askLeadIntro}</p>
        {canClear && (
          <button
            type="button"
            className="ghost small-button lead-ask-clear"
            onClick={() => {
              setVoiceError('');
              if (ttsSnap.current?.sourceId?.startsWith('lead-ask:')) ttsPlayer.stop();
              onClear();
            }}
          >
            {s.askLeadClear}
          </button>
        )}
      </div>

      {ttsSnap.state !== 'idle' && ttsSnap.current?.sourceId?.startsWith('lead-ask:') && <TtsPlaybackStrip embedded />}

      <div ref={scroller} className="lead-ask-scroll">
        {noMembers && (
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
        )}

        {!noMembers && entries.length === 0 && !asking && (
          <div className="lead-ask-starters" role="group" aria-label={s.askLeadTitle}>
            {s.askLeadStarters.map((prompt) => (
              <button key={prompt} type="button" className="ghost lead-ask-starter" onClick={() => submit(prompt)}>
                <SparkleIcon size={14} />
                <span>{prompt}</span>
              </button>
            ))}
          </div>
        )}

        {entries.length > 0 && (
          <ol className="lead-ask-list">
            {entries.map((entry) => {
              const sourceId = `lead-ask:${entry.id}`;
              const speaking = ttsSnap.current?.sourceId === sourceId && ttsSnap.state !== 'idle';
              return (
                <li key={entry.id} className={`lead-ask-entry${speaking ? ' tts-speaking-highlight' : ''}`}>
                  <div className="lead-ask-question">
                    <span className="lead-ask-q-label muted small">{s.askLeadYou}</span>
                    <p>{entry.question}</p>
                  </div>
                  <div className="lead-ask-answer">
                    <Suspense fallback={<Loading />}>
                      <Markdown text={entry.answer} />
                    </Suspense>
                  </div>
                  {entry.routes.length > 0 && (
                    <div className="lead-ask-routes">
                      <p className="lead-ask-routes-title small muted">{s.askLeadRoutesTitle}</p>
                      <ul className="lead-ask-route-list">
                        {entry.routes.map((route) => {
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
                  <div className="lead-ask-answer-bar">
                    <div className="lead-ask-answer-actions">
                      {entry.answer.trim() && (
                        <button
                          type="button"
                          className={`msg-action icon-action${speaking ? ' tts-active' : ''}`}
                          title={speaking ? t.tts.stopListeningTitle : t.tts.listenTitle}
                          aria-label={speaking ? t.tts.stopListening : t.tts.listen}
                          aria-pressed={speaking}
                          onClick={() =>
                            ttsPlayer.playText({
                              sourceId,
                              text: entry.answer,
                              speakerKey: '__lead__',
                              speakerName: t.tts.strip.leadSpeaker,
                              provider: entry.provider,
                              lang,
                            })
                          }
                        >
                          {speaking ? <StopSquareIcon size={15} /> : <SpeakerIcon size={16} />}
                        </button>
                      )}
                    </div>
                    {hasMeta(entry.meta) && <MetaText m={entry.meta} />}
                  </div>
                </li>
              );
            })}
          </ol>
        )}

        {asking && (
          <div className="lead-ask-working" role="status" aria-live="polite">
            <div className="lead-ask-working-text">
              <LogoSpinner size={16} />
              <div className="lead-ask-working-copy">
                <span>{s.askLeadAsking}</span>
                {pendingQuestion && <p className="muted small lead-ask-pending-q">{pendingQuestion}</p>}
              </div>
            </div>
            <button type="button" className="ghost small-button" onClick={onStop}>
              {s.askLeadStop}
            </button>
          </div>
        )}
      </div>

      {(error || voiceError) && (
        <p className="error-line small lead-ask-error" role="alert">
          {voiceError || error}
        </p>
      )}

      {!noMembers && (
        <div className="lead-ask-composer">
          <textarea
            ref={box}
            data-autofocus
            rows={1}
            value={draft}
            maxLength={WORKSPACE_ASK_LIMITS.questionChars}
            placeholder={entries.length > 0 ? s.askLeadFollowUpPlaceholder : s.askLeadPlaceholder}
            aria-label={entries.length > 0 ? s.askLeadFollowUpPlaceholder : s.askLeadPlaceholder}
            readOnly={asking}
            aria-busy={asking}
            onChange={(e) => {
              setVoiceError('');
              updateDraft(e.target.value);
            }}
            onKeyDown={onKeyDown}
          />
          <div className="lead-ask-composer-actions">
            {!asking && (
              <VoiceButton
                onText={onVoiceText}
                onError={setVoiceError}
                onOpenSettings={() => {
                  restoreFocus.current = false;
                  onNavigated();
                  onClose();
                }}
              />
            )}
            {asking ? (
              <button type="button" className="ghost small-button lead-ask-submit" onClick={onStop}>
                {s.askLeadStop}
              </button>
            ) : (
              <button type="button" className="primary small-button lead-ask-submit" disabled={!draft.trim()} onClick={() => submit()}>
                {s.askLeadSend}
              </button>
            )}
          </div>
        </div>
      )}
    </DialogShell>
  );
}
