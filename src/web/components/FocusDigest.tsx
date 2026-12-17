import { asksForReview, type NeedsItem, type RoundDigest } from '../focus';
import { useT } from '../i18n';
import { replyElementId, revealMessage, revealQuote, reviewElementId } from '../review';
import { Logo } from './Logo';

/** What a review kind's item says: its note, after whom it is about. */
const REVIEW_KINDS = new Set<NeedsItem['kind']>(['risk', 'decision', 'conflict', 'verify']);

/**
 * Focus reading's digest of the round the team answered, after its last message or above the lead member's
 * review that ends the list (`digestBefore()` in src/web/focus.ts): what needs the user, each with a way to it,
 * then the summary of the round's lead review, then each member's first sentence. While the team works, only
 * what needs the user. Neutral: the colour of a decision stays on its own card (one place on the screen).
 */
export function FocusDigest({
  items,
  digest,
  running,
  leadReview,
}: {
  items: NeedsItem[];
  digest: RoundDigest;
  running: boolean;
  /** Lead review is on for the chat: without it, the digest says how to get the lead member's review. */
  leadReview: boolean;
}) {
  const t = useT();
  const review = running ? undefined : digest.review;
  // One member's line says what its reply already shows above: the lines come with two or more.
  const lines = running || digest.lines.length < 2 ? [] : digest.lines;
  // The round's review skipped or failed: said where its summary would be (its card, under the digest, can have it done).
  const note = running || review ? undefined : digest.reviewNote;
  const hint = asksForReview({ running, reviewed: Boolean(review || note), leadReview, lines: lines.length });
  if (!items.length && !review && !note && !lines.length) return null;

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
      case 'tools':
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

  return (
    <section className="focus-digest" aria-label={t.focus.digest}>
      <header className="focus-digest-head">
        <Logo size={18} />
        <strong>{t.focus.digest}</strong>
      </header>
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
    </section>
  );
}
