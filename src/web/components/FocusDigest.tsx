import { useEffect, useRef, useState } from 'react';
import type { CoachingNudgeKind, CoachingPlaybookId } from '../../shared/types';
import { coachingFocusTipVisible } from '../../shared/coaching';
import { buildRoundDigestScript } from '../../shared/speechScript';
import { api } from '../api';
import { targetForCoachingNudge } from '../coaching';
import { asksForReview, type NeedsItem, type RoundDigest } from '../focus';
import { useI18n } from '../i18n';
import { replyElementId, revealMessage, revealQuote, reviewElementId } from '../review';
import { ttsPlayer } from '../ttsPlayer';
import { useTtsSnapshot } from '../useTts';
import { CoachingNudgeArt } from './CoachingNudgeArt';
import { SparkleIcon, SpeakerIcon, StopSquareIcon } from './icons';
import { Logo, LogoSpinner } from './Logo';
import '../tts.css';

/** What a review kind's item says: its note, after whom it is about. */
const REVIEW_KINDS = new Set<NeedsItem['kind']>(['risk', 'decision', 'conflict', 'verify']);

/**
 * Focus reading's digest of the round the team answered, after its last message or above the lead member's
 * review that ends the list (`digestBefore()` in src/web/focus.ts): what needs the user, each with a way to it,
 * then the summary of the round's lead review, then each member's first sentence. While the team works, only
 * what needs the user. Neutral: the colour of a decision stays on its own card (one place on the screen).
 */
export function FocusDigest({
  convId,
  convTitle,
  items,
  digest,
  running,
  leadReview,
  coachingEnabled,
  coachingNudge,
  onDismissCoachingNudge,
  onOpenMindsetTour,
  onStartCoachingPlaybook,
}: {
  convId?: string;
  convTitle?: string;
  items: NeedsItem[];
  digest: RoundDigest;
  running: boolean;
  /** Lead review is on for the chat: without it, the digest says how to get the lead member's review. */
  leadReview: boolean;
  /** Optional quiet workflow coaching tip shown only when idle, nothing needs the user, and coaching is on. */
  coachingEnabled?: boolean;
  coachingNudge?: CoachingNudgeKind | null;
  onDismissCoachingNudge?: (kind: CoachingNudgeKind) => void;
  onOpenMindsetTour?: () => void;
  onStartCoachingPlaybook?: (playbook: CoachingPlaybookId) => void;
}) {
  const { t, lang } = useI18n();
  const ttsSnap = useTtsSnapshot();
  const [briefingBusy, setBriefingBusy] = useState(false);
  const [briefingError, setBriefingError] = useState('');
  const briefingAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    briefingAbortRef.current?.abort();
    briefingAbortRef.current = null;
    setBriefingBusy(false);
    setBriefingError('');
    return () => {
      briefingAbortRef.current?.abort();
      briefingAbortRef.current = null;
    };
  }, [convId]);

  const review = running ? undefined : digest.review;
  // One member's line says what its reply already shows above: the lines come with two or more.
  const lines = running || digest.lines.length < 2 ? [] : digest.lines;
  // The round's review skipped or failed: said where its summary would be (its card, under the digest, can have it done).
  const note = running || review ? undefined : digest.reviewNote;
  const hint = asksForReview({ running, reviewed: Boolean(review || note), leadReview, lines: lines.length });
  const hasDigestContent = Boolean(review || note || lines.length);
  const showCoachingTip =
    hasDigestContent &&
    coachingFocusTipVisible({
      enabled: Boolean(coachingEnabled),
      running,
      hasPendingNeed: items.length > 0,
      isSharePage: false,
      nudge: coachingNudge ?? null,
    });
  const nudgeCopy = showCoachingTip && coachingNudge ? t.coaching.nudges[coachingNudge] : undefined;
  const nudgeTarget = showCoachingTip && coachingNudge ? targetForCoachingNudge(coachingNudge) : undefined;
  if (!items.length && !hasDigestContent) return null;

  const label = (item: NeedsItem): string => {
    // A member by its @name, as in the chat; the lead member by its name alone.
    const who = item.agent ? (item.lead ? item.agent : `@${item.agent}`) : '';
    switch (item.kind) {
      case 'approval':
      case 'handover':
      case 'outbox':
      case 'question':
      case 'steps':
      case 'failed':
        return t.focus.item[item.kind](who);
      case 'design':
      case 'checks':
        return t.focus.item[item.kind];
      default:
        return item.note ?? '';
    }
  };
  const go = (item: NeedsItem) => {
    // A review's point about a reply goes to its words, opening the reply first; else to its card.
    if (item.messageId) revealQuote(item.messageId, item.quote);
    else revealMessage(item.anchor);
  };

  const digestSourceId = `digest:${convId ?? 'current'}`;
  const briefingSourceId = `briefing:${convId ?? 'current'}`;
  const playingDigest = ttsSnap.current?.sourceId === digestSourceId && ttsSnap.state !== 'idle';
  const playingBriefing = ttsSnap.current?.sourceId === briefingSourceId && ttsSnap.state !== 'idle';
  const digestScript = buildRoundDigestScript({
    lang,
    needs: items.map((item) => label(item)),
    reviewSummary: review?.summary || (note ? t.focus.reviewNote[note] : undefined),
    memberLines: lines.map((l) => ({ name: l.agent, text: l.text })),
  });

  const onListenDigest = () => {
    setBriefingError('');
    if (playingDigest) {
      ttsPlayer.stop();
      return;
    }
    if (!digestScript) return;
    ttsPlayer.playText({
      sourceId: digestSourceId,
      text: digestScript,
      speakerKey: '__digest__',
      speakerName: t.tts.strip.digestSpeaker,
      lang,
      kind: 'digest',
      conversationId: convId,
      conversationTitle: convTitle,
      alreadySpokenProse: true,
    });
  };

  const onListenBriefing = async () => {
    if (!convId) return;
    setBriefingError('');
    if (playingBriefing) {
      ttsPlayer.stop();
      return;
    }
    briefingAbortRef.current?.abort();
    const ac = new AbortController();
    briefingAbortRef.current = ac;
    // Bless the shared audio element synchronously inside the tap gesture before the async briefing LLM call.
    ttsPlayer.unlockAudio();
    setBriefingBusy(true);
    try {
      const res = await api.conversationBriefing(convId, { lang }, ac.signal);
      if (ac.signal.aborted) return;
      ttsPlayer.playText({
        sourceId: briefingSourceId,
        text: res.script,
        speakerKey: '__briefing__',
        speakerName: res.source === 'llm' ? t.tts.briefingSourceLlm : t.tts.briefingSourceDigest,
        lang,
        kind: 'briefing',
        conversationId: convId,
        conversationTitle: convTitle,
        alreadySpokenProse: true,
      });
    } catch (err) {
      if (ac.signal.aborted) return;
      setBriefingError(t.tts.briefingError(err instanceof Error ? err.message : String(err)));
    } finally {
      if (briefingAbortRef.current === ac) {
        briefingAbortRef.current = null;
        setBriefingBusy(false);
      }
    }
  };

  return (
    <section className="focus-digest" aria-label={t.focus.digest}>
      <header className="focus-digest-head">
        <span className="focus-digest-title">
          <Logo size={18} />
          <strong>{t.focus.digest}</strong>
        </span>
        <span className="focus-digest-actions">
          {Boolean(digestScript || playingDigest) && (
            <button
              type="button"
              className={`ghost small-button focus-digest-listen-btn${playingDigest ? ' tts-active' : ''}`}
              title={playingDigest ? t.tts.stopListeningTitle : t.tts.listenDigestTitle}
              aria-pressed={playingDigest}
              onClick={onListenDigest}
            >
              {playingDigest ? <StopSquareIcon size={13} /> : <SpeakerIcon size={14} />}
              <span>{playingDigest ? t.tts.stopListening : t.tts.listenDigest}</span>
            </button>
          )}
          {convId && !running && (
            <button
              type="button"
              className={`ghost small-button focus-digest-listen-btn${playingBriefing ? ' tts-active' : ''}`}
              title={playingBriefing ? t.tts.stopListeningTitle : t.tts.briefingTitle}
              aria-pressed={playingBriefing}
              disabled={briefingBusy}
              onClick={() => void onListenBriefing()}
            >
              {briefingBusy ? <LogoSpinner size={13} /> : playingBriefing ? <StopSquareIcon size={13} /> : <SparkleIcon size={14} />}
              <span>{briefingBusy ? t.tts.briefingLoading : playingBriefing ? t.tts.stopListening : t.tts.briefing}</span>
            </button>
          )}
        </span>
      </header>
      {briefingError && <p className="focus-digest-briefing-err">{briefingError}</p>}
      {items.length > 0 && (
        <div className="focus-section">
          <h4>{t.focus.needs(items.length)}</h4>
          <ul className="focus-needs">
            {items.map((item, i) => {
              const text = label(item);
              return (
                <li key={`${item.anchor}-${i}`} className={`focus-need ${item.kind}`}>
                  <span className="focus-need-text">
                    {REVIEW_KINDS.has(item.kind) && (
                      <span className={`review-kind ${item.kind}`}>{t.review.kinds[item.kind as keyof typeof t.review.kinds]}</span>
                    )}
                    {REVIEW_KINDS.has(item.kind) && item.agent && <span className="muted small">@{item.agent}</span>}
                    <span>{text}</span>
                  </span>
                  <button type="button" className="ghost small-button focus-go" aria-label={t.focus.goTo(text)} onClick={() => go(item)}>
                    {t.focus.go}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {review && (
        <div className="focus-section">
          <h4>{t.focus.reviewSummary}</h4>
          <p className="focus-review-summary">{review.summary}</p>
          <button
            type="button"
            className="ghost small-button focus-go focus-read-review"
            onClick={() => revealMessage(reviewElementId(review.id))}
          >
            {t.focus.readReview}
          </button>
        </div>
      )}
      {note && (
        <div className="focus-section">
          <h4>{t.focus.reviewSummary}</h4>
          <p className="muted focus-review-note">{t.focus.reviewNote[note]}</p>
        </div>
      )}
      {lines.length > 0 && (
        <div className="focus-section">
          <h4>{t.focus.members}</h4>
          <ul className="focus-lines">
            {lines.map((l) => {
              const name = l.lead ? l.agent : `@${l.agent}`;
              return (
                <li key={l.messageId}>
                  <button
                    type="button"
                    className="focus-line focus-go"
                    title={t.focus.goToReply(name)}
                    onClick={() => revealMessage(replyElementId(l.messageId))}
                  >
                    <strong>{name}</strong>
                    <span>{l.text}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          {hint && <p className="muted small focus-hint">{t.focus.noReview}</p>}
        </div>
      )}
      {showCoachingTip && coachingNudge && nudgeCopy && nudgeTarget && (
        <div className={`focus-coaching-tip${nudgeTarget.art ? ' has-art' : ''}`} role="note" aria-label={t.coaching.focusTipLabel}>
          <div className="coaching-nudge-main">
            <p className="focus-coaching-tip-text small">{nudgeCopy.text}</p>
            {nudgeTarget.art && <CoachingNudgeArt kind={nudgeTarget.art} />}
          </div>
          <div className="focus-coaching-tip-actions">
            {nudgeTarget.playbook && onStartCoachingPlaybook ? (
              <button type="button" className="ghost small-button" onClick={() => onStartCoachingPlaybook(nudgeTarget.playbook!)}>
                {nudgeCopy.action}
              </button>
            ) : nudgeTarget.openTour && onOpenMindsetTour ? (
              <button type="button" className="ghost small-button" onClick={onOpenMindsetTour}>
                {nudgeCopy.action}
              </button>
            ) : nudgeTarget.href ? (
              <a className="ghost small-button button-link" href={nudgeTarget.href}>
                {nudgeCopy.action}
              </a>
            ) : null}
            {onDismissCoachingNudge && (
              <button
                type="button"
                className="icon-button focus-coaching-tip-close"
                aria-label={t.coaching.nudgeDismiss}
                title={t.coaching.nudgeDismiss}
                onClick={() => onDismissCoachingNudge(coachingNudge)}
              >
                ×
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
