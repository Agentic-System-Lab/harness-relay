// A shared conversation is one HTML page that looks like the chat: the header and the messages, as the
// app shows them, without tool calls and thinking. These are the parts of making it that need no DOM.

import {
  GH_MISSING,
  GH_SIGNED_OUT,
  SHARE_FILES_MAX,
  SHARE_FILES_MAX_BYTES,
  SHARE_FILE_LINKS_MAX,
  SHARE_FILE_URL_MAX,
  SHARE_MAX_BYTES,
  providerLabel,
  LEAD_SKILL_AGENT_ID,
  type ChatMessage,
  type Provider,
  type ReviewKind,
  type ShareFileInfo,
  type ShareFileRef,
  type SharedPage,
  type SideFollowUpThread,
} from '../shared/types';
import { sideFollowUpElementId } from '../shared/sideFollowUp';
import { SHARE_PROFILE_CLOSE_ID } from '../shared/avatar';
import type { MemberProfileView } from './avatars';
import { providerColor, initials } from './util';
import { looksSecret, shareFileHref } from '../shared/share';
export { looksSecret } from '../shared/share';
import { messageText } from './copy';
import { clip, plainLine } from './plainText';
export { clip, graphemes, plainLine } from './plainText';
import type { Messages } from './i18n';
import { FOCUS_LEAD, sharedReplyFolds, type SharedFoldFacts, type SharedRoundDigest } from './focus';
import { quoteElementId, replyElementId, reviewElementId } from './review';

/** Harness Relay's website: every shared page links to it. */
export const HARNESS_RELAY_URL = 'https://harnessrelay.app/';

/**
 * What a shared page leaves out: the agents' tool calls and thinking (and the to-do lists, permission
 * requests and changed files that come of them), and what only means something in the app: its
 * controls, the header's badges (mode and rounds, file permission, schedule) and the full-access
 * warning beside the title, and a branch's "Continued from" after its title and its messages (a link into the app).
 */
export const SHARE_DROP = [
  '.tool-group',
  '.todo',
  '.approval-card',
  '.approval-done',
  '.approval-group',
  '.outbox-card',
  // What the user's long-term memory holds stays out of a shared page.
  '.memory-card',
  '.memory-recalled',
  // A task card keeps what the reply did in its task group: not the link to the board, which is the app's.
  '.task-part-board',
  '.event-block',
  '.changes-card',
  // A result card keeps its file and preview: Open and Download are the app's own.
  '.result-card-actions',
  '.ask-card',
  // When a member answers again after its plan's limit resets: the app's own, gone by the time a reader looks.
  '.limit-retry',
  // A steps card keeps its steps and how the user left them: not what it asks of the user in the chat.
  '.steps-wait',
  '.steps-actions',
  '.steps-closed',
  '.steps-later',
  // Declarative UI keeps its rendered content on shared pages; interactive submit/toggle controls and live iframes drop.
  '.ui-submit-bar',
  '.ui-plain-toggle',
  '.ui-table-bar',
  '.ui-rank-btns',
  '.ui-actions-row',
  '.ui-card-tools',
  '.ui-widget-propose',
  '.ui-widget-frame',
  '.typing',
  '.live-tag',
  '.plan-confirm',
  '.plan-rec-actions',
  '.plan-next',
  '.plan-diagnostic',
  '.plan-note',
  '.grok-trust',
  '.mermaid-bar',
  '.chat-head-actions',
  '.chat-head-badges',
  '.head-warning',
  '.more-button',
  '.plan-ask-save',
  '.plan-review',
  // A team checks card's Ask a member to fix it (its buttons go as every button does).
  '.checks-fix',
  // A stopped or failed review card's word on the next review: the chat's state, not the page's.
  '.review-later',
  '.file-missing',
  '.branch-divider',
  '.head-branch',
];

/**
 * The cards that waited for the user's decision when the page was shared (an outbox item to confirm, a
 * permission request), which a shared page keeps, neutral and with nothing to press (shareDecision):
 * not the secrets, fixed command, interactive command and hand-over cards, which it leaves out whole.
 */
export const SHARE_DECISIONS = ['.outbox-card.decision-card', '.approval-card:not(.reviewing):not(.handover-card)'];

/**
 * A card that waited for a decision, as a shared page shows it (design/design-language.md, 10.5): grey,
 * titled "Was waiting for a decision" (never "Needs your decision", which would ask its reader), its
 * buttons there but disabled, beside "This is a shared copy". It names only what kind of card it was
 * (`label`, the card's own name: "@Claude wants to run a command", "Content @Claude wants to send"):
 * what it held (a mail's addresses and words, a command, a file's path) stays in the app.
 */
export function shareDecision(o: { label: string; icon: string; waited: string; buttons: string[]; copy: string }): string {
  const buttons = o.buttons
    .map((text, i) => `<button type="button" class="${i === 0 ? 'primary' : 'ghost'} small-button" disabled>${escapeHtml(text)}</button>`)
    .join('');
  return (
    `<section class="share-decision" aria-label="${escapeHtml(o.waited)}">` +
    '<header class="approval-head">' +
    `<span class="approval-icon" aria-hidden="true">${escapeHtml(o.icon)}</span>` +
    `<strong>${escapeHtml(o.label)}</strong>` +
    `<span class="approval-waiting">${escapeHtml(o.waited)}</span>` +
    '</header>' +
    `<div class="approval-actions">${buttons}<span class="share-copy-note">${escapeHtml(o.copy)}</span></div>` +
    '</section>'
  );
}

/**
 * The bar at the top of a shared page (10.5): the conversation's title, the day it was shared, and that it
 * is a copy. Nothing else: the website's own top bar is around it on the viewer, and the foot links there too.
 */
export function shareInfoBar(o: { title: string; shared: string; copy: string }): string {
  return (
    '<div class="share-info">' +
    `<strong class="share-info-title">${escapeHtml(o.title)}</strong>` +
    `<span class="share-info-date">${escapeHtml(o.shared)}</span>` +
    `<span class="share-info-copy">${escapeHtml(o.copy)}</span>` +
    '</div>'
  );
}

/** The most of the opening message a shared page's description quotes, in characters as a reader counts them. */
export const SHARE_OPENING_CHARS = 120;

/**
 * The coding agents that answered in `messages`, each once, in the order they first did: not a reply that
 * failed, nor a member that passed.
 */
export function shareAgents(messages: readonly ChatMessage[]): Provider[] {
  const seen = new Set<Provider>();
  for (const m of messages) {
    if (m.author.kind !== 'agent' || !m.provider || m.passed || m.status === 'error') continue;
    seen.add(m.provider);
  }
  return [...seen];
}

/**
 * What a shared page says it is, for link previews (its description, which the share links read): the
 * coding agents that answered, and how the conversation began (the start of its first message of the
 * user's), in the page's language. Empty when it has neither.
 */
export function shareSummary(messages: readonly ChatMessage[], words: Messages['share']['page']): string {
  const agents = shareAgents(messages).map((p) => providerLabel(p));
  const first = messages.find((m) => m.author.kind === 'user');
  const opening = first ? clip(plainLine(messageText(first)), SHARE_OPENING_CHARS) : '';
  if (!agents.length) return opening;
  const members = words.members(agents);
  return opening ? words.answered(members, opening) : words.conversation(members);
}

/** MessageItem's roots. Plans, reviews and checks are system messages rendered as plan cards. */
const MESSAGE_CLASSES = ['msg-user', 'msg-agent', 'msg-system', 'plan-card'];

/** Only the messages, in order, even when ChatView puts a preview card, task purpose note or other controls alongside them. */
export function messageElements<T extends { classList: { contains(name: string): boolean } }>(children: T[]): T[] {
  return children.filter(
    (el) => MESSAGE_CLASSES.some((name) => el.classList.contains(name)) && !el.classList.contains('task-purpose-note'),
  );
}

/**
 * The words the lead agent's reviews on a shared page quote, as the chat marks them in their replies
 * (each ready review's points about a reply, with words): the id of the mark that has them on the page
 * (`quoteElementId`), the reply, the words and their kind.
 */
export function shareQuotes(messages: readonly ChatMessage[]): { id: string; replyId: string; quote: string; kind: ReviewKind }[] {
  return messages.flatMap((m) =>
    m.review?.status === 'ready'
      ? (m.review.highlights ?? []).flatMap((h, i) =>
          h.messageId && h.quote ? [{ id: quoteElementId(m.id, i), replyId: h.messageId, quote: h.quote, kind: h.kind }] : [],
        )
      : [],
  );
}

/**
 * Where each review point's @name links on a shared page, which runs no script: the words it quotes,
 * when they were marked in their reply (`marked`, by mark id), else the reply, when the page has it
 * (`onPage`, by message id). A point is the `index`-th of review `reviewId`, as its card lists them; one
 * with no @name on the card (about the replies as a whole), or with nowhere to go, is left out.
 */
export function shareReviewLinks(
  messages: readonly ChatMessage[],
  marked: ReadonlySet<string>,
  onPage: ReadonlySet<string>,
): { reviewId: string; index: number; href: string }[] {
  return messages.flatMap((m) =>
    m.review?.status === 'ready'
      ? (m.review.highlights ?? []).flatMap((h, index) => {
          if (!h.messageId || !h.agentName) return [];
          const quote = quoteElementId(m.id, index);
          const target = marked.has(quote) ? quote : onPage.has(h.messageId) ? replyElementId(h.messageId) : undefined;
          return target ? [{ reviewId: m.id, index, href: `#${target}` }] : [];
        })
      : [],
  );
}

/**
 * Buttons that show content (the title, a diagram, the reply a review's point is about) stay, as plain
 * elements (a point's @name then links to its words: shareReviewLinks). Every other button goes.
 */
export const SHARE_KEEP_BUTTONS = [
  'chat-title',
  'mermaid-zoom',
  'review-reply-link',
  'follow-up-has-history',
  'member-identity-btn',
  'msg-avatar-btn',
  'ui-choice-card',
  'ui-tab-btn',
  'ui-chart-legend-btn',
];

/**
 * A role folded to its first lines (RoleText, as in the team design): its box, the class that folds its
 * text (a <p>), and its "Show more" button, which a shared page turns into shareFold().
 */
export const SHARE_FOLD = { box: 'role-text', folded: 'folded', button: 'show-more' };

/**
 * A team design the app shows folded into one line (MessageItem's PlanCard, which keeps the whole design
 * hidden under it): on a shared page a native <details>, its line the summary, which opens the design
 * with no script, its "View team" reading "Hide" while open (sharePage's strip).
 */
export const SHARE_PLAN_FOLD = {
  folded: 'plan-folded',
  full: 'plan-folded-full',
  summary: 'plan-folded-summary',
  copy: 'plan-card-copy',
  details: 'plan-share-fold',
  view: 'plan-share-view',
  hide: 'plan-share-hide',
} as const;

/**
 * A member reply folded to its key points on a shared page (zero JS): a native `<details>` placed
 * right after `.focus-answer` (matching `.focus-toggle` in the app) that starts closed so every
 * eligible member reply shows its key points by default and expands details on click.
 */
export const SHARE_FOCUS_FOLD = {
  details: 'share-focus-fold',
  more: 'share-focus-more',
  less: 'share-focus-less',
  answer: 'focus-answer',
  detail: 'focus-detail',
  cut: 'focus-cut',
  masked: 'masked',
} as const;

/**
 * How wide a window a shared page's roles are measured in (sharePage.tsx): wide enough for its widest
 * layout, with the chat's column at its widest and none of styles.css's narrow layouts (max-width media
 * queries) in force.
 */
export const SHARE_WIDEST = 1600;

/**
 * "Show more" on a shared page, which runs no script: a <details> whose <summary> opens and folds the
 * role it is in with CSS alone (SHARE_CSS), naming what a click does. `open`: the role was shown whole
 * in the chat.
 */
export function shareFold(o: { open: boolean; more: string; less: string }): string {
  return (
    `<details class="share-fold"${o.open ? ' open' : ''}><summary class="${SHARE_FOLD.button}">` +
    `<span class="share-fold-more">${escapeHtml(o.more)}</span>` +
    `<span class="share-fold-less">${escapeHtml(o.less)}</span>` +
    '</summary></details>'
  );
}

/**
 * "Show full reply" / "Key points only" on a shared page, which runs no script: a native `<details>`
 * starting closed by default whose `<summary>` unfolds and folds the reply with CSS alone (`SHARE_CSS`).
 */
export function shareFocusFold(o: { more: string; less: string }): string {
  return (
    `<details class="${SHARE_FOCUS_FOLD.details}"><summary class="show-more focus-toggle">` +
    `<span class="${SHARE_FOCUS_FOLD.more}">${escapeHtml(o.more)}</span>` +
    `<span class="${SHARE_FOCUS_FOLD.less}">${escapeHtml(o.less)}</span>` +
    '</summary></details>'
  );
}

/**
 * Pure-HTML zero-JS "This round at a glance" (`.focus-digest`) card for a shared page: keeps the
 * logo header, ready lead review summary (with `#review-<id>` jump link when on page) or
 * skipped/failed note, and each member's first sentence (linking to `#msg-<id>` when on page).
 * Never emits "Needs you", the "enable lead review in Team settings" hint, or the top-right
 * "Listen" / "Spoken briefing" buttons.
 */
export function shareFocusDigest(o: {
  digest: SharedRoundDigest;
  logo: string;
  onPageReplies?: ReadonlySet<string>;
  onPageReviews?: ReadonlySet<string>;
  words: Pick<Messages['focus'], 'digest' | 'reviewSummary' | 'readReview' | 'reviewNote' | 'members'>;
}): string {
  const { digest, words } = o;
  const sections: string[] = [];
  if (digest.review) {
    const link =
      !o.onPageReviews || o.onPageReviews.has(digest.review.id)
        ? `<a class="ghost small-button focus-go focus-read-review" href="#${escapeHtml(reviewElementId(digest.review.id))}">${escapeHtml(words.readReview)}</a>`
        : '';
    sections.push(
      '<div class="focus-section">' +
        `<h4>${escapeHtml(words.reviewSummary)}</h4>` +
        `<p class="focus-review-summary">${escapeHtml(digest.review.summary)}</p>` +
        link +
        '</div>',
    );
  } else if (digest.reviewNote) {
    sections.push(
      '<div class="focus-section">' +
        `<h4>${escapeHtml(words.reviewSummary)}</h4>` +
        `<p class="muted focus-review-note">${escapeHtml(words.reviewNote[digest.reviewNote])}</p>` +
        '</div>',
    );
  }
  if (digest.lines.length >= 2) {
    const items = digest.lines
      .map((l) => {
        const name = l.lead ? l.agent : `@${l.agent}`;
        const inner = `<strong>${escapeHtml(name)}</strong><span>${escapeHtml(l.text)}</span>`;
        if (!o.onPageReplies || o.onPageReplies.has(l.messageId)) {
          return `<li><a class="focus-line focus-go" href="#${escapeHtml(replyElementId(l.messageId))}">${inner}</a></li>`;
        }
        return `<li><div class="focus-line focus-line-static">${inner}</div></li>`;
      })
      .join('');
    sections.push(`<div class="focus-section"><h4>${escapeHtml(words.members)}</h4><ul class="focus-lines">${items}</ul></div>`);
  }
  if (!sections.length) return '';
  return (
    `<section class="focus-digest" aria-label="${escapeHtml(words.digest)}">` +
    `<header class="focus-digest-head"><span class="focus-digest-title">${o.logo}<strong>${escapeHtml(words.digest)}</strong></span></header>` +
    sections.join('') +
    '</section>'
  );
}

/** What `shareFocusFolds()` reads and updates on a shared agent reply element: a DOM Element is one. */
export interface FocusFoldElement {
  classList: {
    add(...names: string[]): void;
    remove(...names: string[]): void;
  };
  style: {
    setProperty(name: string, value: string): void;
    removeProperty(name: string): string | void;
  };
  insertAdjacentHTML(where: 'afterend' | 'beforebegin' | 'beforeend', html: string): void;
}

export interface SharedReplyFoldEntry<E extends FocusFoldElement = FocusFoldElement> {
  reply: E;
  body: E;
  answer?: E;
  actions?: E;
  facts: Omit<SharedFoldFacts, 'hasLeadCut'>;
  lead?: { cut: number; masked: boolean };
}

/**
 * Applies default key-points folding to each shared agent reply (`sharedReplyFolds()`):
 * resets any live-screen fold classes/styles, cuts tall `.focus-answer` blocks to their measured
 * opening, and inserts a closed `<details class="share-focus-fold">` toggle right after `.focus-answer`
 * (or before `.msg-actions` / at the end of `.msg-body` if no `.focus-answer` is present).
 * Replies that do not fold stay whole with no toggle.
 */
export function shareFocusFolds<E extends FocusFoldElement>(
  entries: readonly SharedReplyFoldEntry<E>[],
  words: { more: string; less: string },
): void {
  for (const entry of entries) {
    entry.reply.classList.remove('focus-folded');
    entry.answer?.classList.remove(SHARE_FOCUS_FOLD.cut, SHARE_FOCUS_FOLD.masked);
    entry.answer?.style.removeProperty('--focus-cut');
    const folds = sharedReplyFolds({ ...entry.facts, hasLeadCut: entry.lead !== undefined });
    if (!folds) continue;
    if (entry.answer && entry.lead) {
      entry.answer.classList.add(SHARE_FOCUS_FOLD.cut);
      if (entry.lead.masked) entry.answer.classList.add(SHARE_FOCUS_FOLD.masked);
      entry.answer.style.setProperty('--focus-cut', `${Math.ceil(entry.lead.cut)}px`);
    }
    const toggle = shareFocusFold(words);
    if (entry.answer) entry.answer.insertAdjacentHTML('afterend', toggle);
    else if (entry.actions) entry.actions.insertAdjacentHTML('beforebegin', toggle);
    else entry.body.insertAdjacentHTML('beforeend', toggle);
  }
}

/** What shareRoleFolds() reads and changes of an element: a DOM Element is one. */
export interface FoldElement {
  tagName: string;
  children: ArrayLike<FoldElement>;
  classList: { contains(name: string): boolean; remove(name: string): void };
  getAttribute(name: string): string | null;
  insertAdjacentHTML(where: 'afterend', html: string): void;
  remove(): void;
}

/** The first element inside `el` (at any depth, in order) that `test` takes. */
function findInside<E extends FoldElement>(el: E, test: (e: E) => boolean): E | undefined {
  for (const child of Array.from(el.children) as E[]) {
    if (test(child)) return child;
    const inner = findInside(child, test);
    if (inner) return inner;
  }
  return undefined;
}

/**
 * The roles (each a `.role-text`) as a shared page shows them. No script runs there to measure a role
 * at the viewer's width, and CSS cannot tell whether text overflows, so each one's text is whole,
 * never cut with nothing to open it, unless it is `long`: too long for its lines however wide a screen
 * shows it, as the sharing browser lays it out at the page's widest (SHARE_WIDEST; undefined when it
 * could not be measured, and then a role with "Show more" on screen counts). A long role gets
 * shareFold() in place of its button, folded or open as it was on screen, and SHARE_CSS folds its text
 * while that is shut. Another browser, or other fonts, may wrap a role right at its limit otherwise:
 * there it shows whole a line longer than the app would fold it, or with a "Show more" that opens
 * nothing more.
 */
export function shareRoleFolds<E extends FoldElement>(roles: { box: E; long?: boolean }[], words: { more: string; less: string }): void {
  for (const { box, long } of roles) {
    const text = findInside(box, (e) => e.tagName.toLowerCase() === 'p');
    text?.classList.remove(SHARE_FOLD.folded);
    const button = findInside(box, (e) => e.tagName.toLowerCase() === 'button' && e.classList.contains(SHARE_FOLD.button));
    if (!(long ?? Boolean(button))) continue;
    const toggle = shareFold({ open: button?.getAttribute('aria-expanded') === 'true', ...words });
    (button ?? text)?.insertAdjacentHTML('afterend', toggle);
    button?.remove();
  }
}

/**
 * Whether a rule of the app's stylesheets is KaTeX's (its fonts, its typesetting, its equation
 * counters): a shared page shows each formula as MathML, which the browser draws by itself, since it
 * may load no font (SHARE_CSP); KaTeX's HTML is not there for these rules to style.
 */
export function isKatexCss(cssText: string): boolean {
  return /\.katex\b|KaTeX_|katexEqnNo/.test(cssText);
}

/** A CSS rule as `cssWithoutKatex` reads it: a `CSSRule`, whose rules inside when it groups some (`@media`, `@supports`). */
export interface CssRuleLike {
  cssText: string;
  cssRules?: ArrayLike<CssRuleLike>;
}

/**
 * The text of `rules` without KaTeX's (`isKatexCss`), each rule that groups others (`@media`,
 * `@supports`, `@layer`) kept with the rules of its own that are not KaTeX's, never left out whole for
 * one that is; and left out when it keeps none.
 */
export function cssWithoutKatex(rules: readonly CssRuleLike[]): string[] {
  const out: string[] = [];
  for (const rule of rules) {
    if (!isKatexCss(rule.cssText)) out.push(rule.cssText);
    else if (rule.cssRules && rule.cssText.includes('{')) {
      const inner = cssWithoutKatex(Array.from(rule.cssRules));
      if (inner.length) out.push(`${rule.cssText.slice(0, rule.cssText.indexOf('{')).trim()} {\n${inner.join('\n')}\n}`);
    }
  }
  return out;
}

/**
 * How wide, in the chat's pixels, a part of an inline formula with no place to break may be before a
 * shared page marks the formula long (`math-long`): wider, it might not fit a phone's reply (296 pixels at
 * 320), so the page, which runs no script to measure it where it is read, lets it wrap to a line of its own
 * and scroll in its own box there (SHARE_CSS). Less than that room, as the browser's MathML runs a little
 * wider than KaTeX's HTML.
 */
export const SHARE_LONG_MATH = 240;

/**
 * Styles every shared page brings itself, as they are, whatever browser made it (the app's own come
 * from that browser's copy of them, which leaves out what it cannot read): formulas (MathML) in the
 * math font the reader's system has (macOS's, Windows', the usual ones on Linux), which needs no download,
 * as Chromium does not pick one by itself and draws without stretching brackets; an inline formula
 * drawing only in its own place on the line (as in the chat: one that moves its parts far away, as
 * `\kern{-30em}` or a lowered box with no depth do, could pass for other words); a long inline formula
 * (SHARE_LONG_MATH), inline where it fits, else on a line of its own and no wider than the reply,
 * scrolling sideways in it (in the middle of the line: a box that scrolls has no baseline of its text);
 * a folded role's "Show more" (shareFold). A role's text is folded only while its toggle is shut, and only where :has() works;
 * elsewhere the toggle is hidden and the role shown whole.
 */
export const SHARE_CSS = `
.markdown math {
  font-family: 'STIX Two Math', 'Cambria Math', 'Latin Modern Math', 'Noto Sans Math', math;
}
.markdown .math-inline math {
  clip-path: inset(-0.25em);
}
.markdown .math-long {
  display: inline-block;
  max-width: 100%;
  padding: 2px 0;
  overflow-x: auto;
  overflow-y: hidden;
  vertical-align: middle;
}
.share-fold { display: none; }
.${SHARE_FOCUS_FOLD.details} { display: none; }
.share-page .msg-agent .${SHARE_FOCUS_FOLD.answer}.${SHARE_FOCUS_FOLD.cut} {
  --share-focus-cut: var(--focus-cut);
  --share-focus-mask: none;
}
.share-page .msg-agent .${SHARE_FOCUS_FOLD.answer}.${SHARE_FOCUS_FOLD.cut}.${SHARE_FOCUS_FOLD.masked} {
  --share-focus-mask: linear-gradient(to bottom, #000 calc(100% - 48px), transparent);
}
@media (max-width: 840px) {
  .share-page .msg-agent .${SHARE_FOCUS_FOLD.answer}.${SHARE_FOCUS_FOLD.cut} {
    --share-focus-cut: ${FOCUS_LEAD.max}px;
    --share-focus-mask: linear-gradient(to bottom, #000 calc(100% - 48px), transparent);
  }
}
@supports selector(:has(*)) {
  .share-fold { display: block; }
  .${SHARE_FOLD.box}:has(.share-fold:not([open])) p {
    display: -webkit-box;
    -webkit-line-clamp: var(--lines, 3);
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .${SHARE_FOCUS_FOLD.details} { display: block; align-self: flex-start; justify-self: start; margin: 0; }
  .msg-agent:has(> .msg-body > .${SHARE_FOCUS_FOLD.details}:not([open])):not(:has(:target)) .${SHARE_FOCUS_FOLD.detail} {
    display: none;
  }
  .msg-agent:has(> .msg-body > .${SHARE_FOCUS_FOLD.details}:not([open])):not(:has(:target)) .${SHARE_FOCUS_FOLD.answer}.${SHARE_FOCUS_FOLD.cut} {
    max-height: var(--share-focus-cut);
    overflow: hidden;
    mask-image: var(--share-focus-mask);
  }
  .msg-agent:has(:target) > .msg-body > .${SHARE_FOCUS_FOLD.details} {
    display: none;
  }
}
.share-fold > summary { width: fit-content; list-style: none; cursor: pointer; }
.share-fold > summary::-webkit-details-marker { display: none; }
.share-fold[open] .share-fold-more,
.share-fold:not([open]) .share-fold-less { display: none; }
.${SHARE_FOCUS_FOLD.details} > summary { width: fit-content; margin: 0; list-style: none; cursor: pointer; }
.${SHARE_FOCUS_FOLD.details} > summary::-webkit-details-marker { display: none; }
.${SHARE_FOCUS_FOLD.details}[open] .${SHARE_FOCUS_FOLD.more},
.${SHARE_FOCUS_FOLD.details}:not([open]) .${SHARE_FOCUS_FOLD.less} { display: none; }
@media (pointer: coarse) {
  .${SHARE_FOCUS_FOLD.details} > summary {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    padding: 0;
  }
}
.share-page .focus-digest .focus-digest-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.share-page .focus-digest a.focus-line,
.share-page .focus-digest a.focus-read-review {
  text-decoration: none;
}
.share-page .focus-digest a.focus-read-review {
  display: inline-flex;
  align-items: center;
}
.share-page .focus-digest .focus-line-static {
  cursor: default;
}
.share-page .focus-digest .focus-line-static:hover span {
  text-decoration: none;
}
.${SHARE_PLAN_FOLD.details} > summary { list-style: none; cursor: pointer; }
.${SHARE_PLAN_FOLD.details} > summary::-webkit-details-marker { display: none; }
.${SHARE_PLAN_FOLD.details}[open] > summary { margin-bottom: 8px; }
.${SHARE_PLAN_FOLD.details} .plan-unfold { display: inline-flex; align-items: center; }
.${SHARE_PLAN_FOLD.details}[open] .${SHARE_PLAN_FOLD.view},
.${SHARE_PLAN_FOLD.details}:not([open]) .${SHARE_PLAN_FOLD.hide} { display: none; }
.share-side-follow-up { display: none; }
.share-side-follow-up:target { display: flex; }
.modal-scrim.share-member-profile { display: none; }
.modal-scrim.share-member-profile:target { display: grid; }
.share-project-nav {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 14px;
  padding: 10px 20px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  font-size: 13px;
}
.share-project-nav a {
  color: var(--info);
  text-decoration: none;
  font-weight: 600;
  min-height: 36px;
  display: inline-flex;
  align-items: center;
}
.share-project-nav a:hover { text-decoration: underline; }
.share-project-nav-pos { color: var(--muted); font-size: 12.5px; }
.share-project-nav-siblings {
  margin-left: auto;
  display: inline-flex;
  flex-wrap: wrap;
  gap: 8px 14px;
  align-items: center;
}
.share-jump-target {
  padding: 4px 10px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--info) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--info) 35%, transparent);
}
.share-linked-target {
  outline: 2px solid var(--info);
  outline-offset: 4px;
  border-radius: 12px;
  background: color-mix(in srgb, var(--info) 6%, transparent);
}
.share-project-page {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--bg);
  color: var(--text);
}
.share-project-inner {
  width: 100%;
  max-width: 1040px;
  margin: 0 auto;
  padding: 24px 20px 48px;
  box-sizing: border-box;
  flex: 1;
}
.share-project-header { margin-bottom: 20px; }
.share-project-header h1 { margin: 6px 0 10px; font-size: 28px; line-height: 1.25; overflow-wrap: anywhere; }
.share-project-goal { margin: 0 0 12px; font-size: 15px; line-height: 1.65; white-space: pre-wrap; overflow-wrap: anywhere; }
.share-project-dates { display: flex; flex-wrap: wrap; gap: 8px 20px; margin: 0 0 14px; font-size: 13px; color: var(--muted); }
.share-project-dates dt { display: inline; margin-right: 6px; font-weight: 600; color: var(--text); }
.share-project-dates dd { display: inline; margin: 0; }
.share-project-brief {
  margin: 12px 0;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface);
  padding: 10px 14px;
}
.share-project-brief > summary {
  cursor: pointer;
  font-weight: 600;
  font-size: 14px;
  min-height: 36px;
  display: flex;
  align-items: center;
  gap: 8px;
}
.share-project-brief-body { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--border); }
.share-project-attachments { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
.share-project-jump {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 16px 0 24px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--border);
}
.share-project-jump a {
  display: inline-flex;
  align-items: center;
  min-height: 36px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  font-size: 13px;
  font-weight: 500;
  text-decoration: none;
}
.share-project-jump a:hover { border-color: var(--info); color: var(--info); }
.share-project-section { margin: 28px 0; scroll-margin-top: 20px; }
.share-project-section h2 { margin: 0 0 14px; font-size: 18px; line-height: 1.35; display: flex; align-items: center; gap: 8px; }
.share-project-section .count-pill { font-size: 12px; font-weight: 600; color: var(--muted); background: var(--surface); border: 1px solid var(--border); border-radius: 999px; padding: 1px 8px; }
.share-project-progress {
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 14px 16px;
  background: var(--surface);
  margin-bottom: 20px;
}
.share-progress-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 6px 12px; margin-bottom: 10px; }
.share-progress-bar { display: flex; height: 8px; border-radius: 999px; overflow: hidden; background: var(--border); margin-bottom: 10px; }
.share-progress-seg.done { background: var(--ok, #16a34a); }
.share-progress-seg.active { background: var(--info, #2563eb); }
.share-progress-seg.attention { background: var(--warn, #d97706); }
.share-progress-seg.pending { background: color-mix(in srgb, var(--muted) 35%, transparent); }
.share-progress-stats { display: flex; flex-wrap: wrap; gap: 6px 16px; font-size: 12.5px; color: var(--muted); }
.share-map-wrap {
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface);
  padding: 14px;
  overflow-x: auto;
}
.share-map-wrap svg { display: block; max-width: none; }
.share-map-legend { display: flex; flex-wrap: wrap; gap: 12px 20px; margin-top: 10px; font-size: 12px; color: var(--muted); }
.share-map-legend-item { display: inline-flex; align-items: center; gap: 6px; }
.share-map-line { width: 22px; height: 0; border-top: 2px solid var(--info); display: inline-block; }
.share-map-line.depends { border-top-style: dashed; border-top-color: var(--muted); }
.share-task-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.share-task-item {
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 14px 16px;
  background: var(--bg);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.share-task-top { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; justify-content: space-between; }
.share-task-title { font-size: 15px; font-weight: 600; color: var(--text); text-decoration: none; overflow-wrap: anywhere; }
a.share-task-title:hover { color: var(--info); text-decoration: underline; }
.share-task-open { font-size: 13px; font-weight: 600; color: var(--info); text-decoration: none; white-space: nowrap; }
.share-task-open:hover { text-decoration: underline; }
.share-task-purpose { margin: 0; font-size: 13.5px; color: var(--muted); line-height: 1.5; }
.share-task-meta { display: flex; flex-wrap: wrap; gap: 6px 10px; font-size: 12px; color: var(--muted); align-items: center; }
.share-board-cols { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.share-board-col {
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface);
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.share-board-col-head { display: flex; justify-content: space-between; align-items: center; font-size: 13px; font-weight: 600; }
.share-board-card {
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.share-board-card-title { font-size: 13.5px; font-weight: 600; overflow-wrap: anywhere; }
.share-board-card-notes { margin: 0; font-size: 12.5px; color: var(--muted); line-height: 1.45; overflow-wrap: anywhere; }
.share-board-card-foot { display: flex; flex-wrap: wrap; gap: 6px 10px; font-size: 12px; color: var(--muted); align-items: center; margin-top: 2px; }
.share-board-card-foot a { color: var(--info); text-decoration: none; font-weight: 500; }
.share-board-card-foot a:hover { text-decoration: underline; }
.share-msg-list, .share-ledger-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.share-msg-card, .share-ledger-card {
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 12px 14px;
  background: var(--bg);
}
.share-msg-head, .share-ledger-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; margin-bottom: 6px; font-size: 13px; }
.share-msg-head a, .share-ledger-head a { color: var(--info); text-decoration: none; font-weight: 600; }
.share-msg-head a:hover, .share-ledger-head a:hover { text-decoration: underline; }
.share-msg-body, .share-ledger-summary { margin: 0; font-size: 14px; line-height: 1.55; white-space: pre-wrap; overflow-wrap: anywhere; }
.share-handoff-grid { margin: 8px 0 0; padding: 8px 10px; border-radius: 8px; background: var(--surface); font-size: 12.5px; display: grid; gap: 4px; }
.share-handoff-row dt { display: inline; font-weight: 600; color: var(--muted); margin-right: 6px; }
.share-handoff-row dd { display: inline; margin: 0; }
@media (max-width: 900px) {
  .share-board-cols { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 560px) {
  .share-project-inner { padding: 16px 14px 36px; }
  .share-project-nav { padding: 8px 14px; }
  .share-board-cols { grid-template-columns: 1fr; }
}
`;

/**
 * Pure-HTML `:target` member character profile modal for a shared page (zero script).
 * Mirrors `MemberProfileModal` (`MemberAvatar.tsx`) + `DialogShell` (`DialogShell.tsx`): animated
 * character stage, CLI/outfit/species/model/permission badges, and role & identity section where
 * only the role content scrolls on the y-axis while the header, stage, badges, and role heading
 * stay fixed. Close and backdrop scrim link to `#share-profile-close` (no matching element id) so
 * dismissing the modal clears `:target` without scrolling the conversation.
 */
export function shareMemberProfileModal(view: MemberProfileView, o: { closeLabel: string; closeHref?: string }): string {
  const closeHref = o.closeHref ?? `#${SHARE_PROFILE_CLOSE_ID}`;
  const titleId = `${view.id}-title`;
  const badges = [
    `<span class="provider-tag">${escapeHtml(view.cliName)}</span>`,
    `<span class="badge">${escapeHtml(view.outfitLabel)}</span>`,
    `<span class="badge">${escapeHtml(view.speciesLabel)}</span>`,
    ...(view.modelSummary ? [`<span class="badge">${escapeHtml(view.modelSummary)}</span>`] : []),
    ...(view.permissionLabel ? [`<span class="badge">${escapeHtml(view.permissionLabel)}</span>`] : []),
  ].join('');
  return (
    `<aside id="${escapeHtml(view.id)}" class="modal-scrim relay-dialog-scrim share-member-profile" aria-label="${escapeHtml(view.displayName)}">` +
    `<a class="share-member-profile-scrim" href="${escapeHtml(closeHref)}" aria-label="${escapeHtml(o.closeLabel)}"></a>` +
    `<div class="modal relay-dialog member-profile-dialog" role="dialog" aria-modal="true" aria-labelledby="${escapeHtml(titleId)}">` +
    '<header class="relay-dialog-head">' +
    `<h2 id="${escapeHtml(titleId)}">${escapeHtml(view.displayName)}</h2>` +
    `<a class="ghost small-button relay-dialog-close share-member-profile-close" href="${escapeHtml(closeHref)}">${escapeHtml(o.closeLabel)}</a>` +
    '</header>' +
    '<div class="relay-dialog-body">' +
    `<div class="member-profile" style="--accent: ${escapeHtml(view.accent)}">` +
    '<div class="member-profile-stage">' +
    '<div class="member-profile-aura" aria-hidden="true"></div>' +
    `<span class="avatar avatar-character xl avatar-anim-${escapeHtml(view.animation)}" data-avatar-species="${escapeHtml(view.species)}" data-avatar-outfit="${escapeHtml(view.outfit)}" data-avatar-initials="${escapeHtml(initials(view.displayName.replace(/^@/, '')))}" aria-hidden="true">` +
    `<img src="${escapeHtml(view.avatarSrc)}" alt="" draggable="false" decoding="async">` +
    '</span>' +
    '</div>' +
    `<div class="member-profile-meta"><div class="member-profile-badges">${badges}</div></div>` +
    `<section class="member-profile-role" aria-label="${escapeHtml(view.roleHeading)}">` +
    `<h3>${escapeHtml(view.roleHeading)}</h3>` +
    `<div class="member-profile-role-body"><p${view.roleMuted ? ' class="muted"' : ''}>${escapeHtml(view.roleText)}</p></div>` +
    '</section>' +
    '</div>' +
    '</div>' +
    '</div>' +
    '</aside>'
  );
}

/**
 * Pure-HTML `:target` side panel for one private side follow-up thread on a shared page (zero script).
 * Clicking the reply's changed follow-up pill or a colored highlighted passage navigates to
 * `#side-follow-up-<id>`, revealing this drawer; clicking Close or the scrim returns to `#msg-<replyId>`.
 */
export function shareSideFollowUpPanel(o: {
  thread: SideFollowUpThread;
  messagesHtml: {
    role: 'user' | 'agent';
    html: string;
    attachmentsHtml?: string;
    metaText?: string;
    status: SideFollowUpThread['messages'][number]['status'];
    error?: string;
  }[];
  badge: string;
  selectedTextLabel: string;
  closeLabel: string;
  copyNote: string;
  stoppedNote: string;
  /** Optional character profile for clickable avatar & role name inside the side panel when avatars are enabled. */
  memberProfile?: Pick<MemberProfileView, 'id' | 'species' | 'outfit' | 'avatarSrc' | 'cliName'> & { inspectLabel: string };
}): string {
  const { thread } = o;
  const isLead = thread.agentId === LEAD_SKILL_AGENT_ID;
  const displayName = isLead ? thread.agentName : `@${thread.agentName}`;
  const closeHref = `#${replyElementId(thread.messageId)}`;
  const closeIcon =
    '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">' +
    '<path d="M4 4l8 8M12 4l-8 8" />' +
    '</svg>';
  const profile = o.memberProfile;
  const avatarHtml = profile
    ? `<a class="msg-avatar-btn side-follow-up-avatar-btn share-member-profile-link" href="#${escapeHtml(profile.id)}" aria-label="${escapeHtml(profile.inspectLabel)}">` +
      `<span class="avatar avatar-character side-follow-up-avatar" data-avatar-species="${escapeHtml(profile.species)}" data-avatar-outfit="${escapeHtml(profile.outfit)}" data-avatar-initials="${escapeHtml(initials(thread.agentName))}" aria-hidden="true">` +
      `<img src="${escapeHtml(profile.avatarSrc)}" alt="" draggable="false" decoding="async">` +
      '</span></a>'
    : `<span class="avatar side-follow-up-avatar" aria-hidden="true">${escapeHtml(initials(thread.agentName))}</span>`;
  const nameHtml = profile
    ? `<a class="member-identity-btn ellipsis side-followup-identity share-member-profile-link" href="#${escapeHtml(profile.id)}" aria-label="${escapeHtml(profile.inspectLabel)}"><strong class="member-identity-name">${escapeHtml(displayName)}</strong></a>`
    : `<strong class="ellipsis">${escapeHtml(displayName)}</strong>`;
  const cliName = profile?.cliName ?? providerLabel(thread.provider);
  const quoteBlock =
    thread.kind === 'selection' && thread.quote
      ? '<div class="side-follow-up-context selection">' +
        `<div class="side-follow-up-context-head"><span class="side-follow-up-context-label">${escapeHtml(o.selectedTextLabel)}</span></div>` +
        `<blockquote class="side-follow-up-quote">${escapeHtml(thread.quote)}</blockquote>` +
        '</div>'
      : '';
  const body = o.messagesHtml
    .map((m) => {
      if (m.role === 'user') {
        return `<div class="side-follow-up-msg user"><div class="side-follow-up-bubble">${m.attachmentsHtml ?? ''}${m.html}</div></div>`;
      }
      const extra =
        m.status === 'error' && m.error
          ? `<div class="msg-error">⚠ ${escapeHtml(m.error)}</div>`
          : m.status === 'aborted'
            ? `<p class="muted small">${escapeHtml(o.stoppedNote)}</p>`
            : '';
      const meta = m.metaText ? `<div class="side-follow-up-msg-foot"><span class="msg-meta">${escapeHtml(m.metaText)}</span></div>` : '';
      return `<div class="side-follow-up-msg agent">${m.html}${extra}${meta}</div>`;
    })
    .join('');
  return (
    `<aside id="${escapeHtml(sideFollowUpElementId(thread.id))}" class="share-side-follow-up" aria-label="${escapeHtml(displayName)} · ${escapeHtml(o.badge)}">` +
    `<a class="share-side-scrim" href="${escapeHtml(closeHref)}" aria-label="${escapeHtml(o.closeLabel)}"></a>` +
    `<div class="share-side-drawer" style="--accent: ${providerColor(thread.provider)}">` +
    '<header class="side-follow-up-head">' +
    '<div class="side-follow-up-identity">' +
    avatarHtml +
    nameHtml +
    '</div>' +
    `<a class="share-side-close" href="${escapeHtml(closeHref)}" aria-label="${escapeHtml(o.closeLabel)}">${closeIcon}</a>` +
    '<div class="side-follow-up-head-meta">' +
    `<span class="provider-tag">${escapeHtml(cliName)}</span>` +
    `<span class="side-follow-up-privacy">${escapeHtml(o.badge)}</span>` +
    '</div>' +
    '</header>' +
    quoteBlock +
    `<div class="side-follow-up-messages">${body}</div>` +
    `<footer class="share-side-foot">${escapeHtml(o.copyNote)}</footer>` +
    '</div>' +
    '</aside>'
  );
}

/**
 * How images are made smaller, one step at a time, until the page fits in SHARE_MAX_BYTES: the
 * longest side in pixels, and the WebP (or JPEG) quality.
 */
export const IMAGE_STEPS = [
  { max: 1280, quality: 0.82 },
  { max: 800, quality: 0.7 },
  { max: 480, quality: 0.6 },
];

/**
 * The messages a share holds: all of them, or those up to and including `id`. Undefined when that reply
 * is gone (retried or edited away since): never the whole conversation instead.
 */
export function messagesUpTo(messages: ChatMessage[], id?: string): ChatMessage[] | undefined {
  if (!id) return messages;
  const i = messages.findIndex((m) => m.id === id);
  return i < 0 ? undefined : messages.slice(0, i + 1);
}

/** A reply in it is still being written: a page made now would show it cut short, as if it were done. */
export function stillStreaming(messages: ChatMessage[]): boolean {
  return messages.some((m) => m.status === 'streaming');
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function byteLength(s: string): number {
  return new TextEncoder().encode(s).length;
}

/** A link that still goes somewhere on a page outside the app: a web or mail address. */
export function linkKept(href: string | null): boolean {
  return href !== null && /^(https?:|mailto:)/i.test(href.trim());
}

/**
 * Which images a page of `base` bytes (without them) keeps, when each takes `sizes[i]` bytes
 * (undefined: it could not be read). The largest are left out first until the page fits in `limit`.
 * Null when the page is too large even without images.
 */
export function keepImages(base: number, sizes: (number | undefined)[], limit = SHARE_MAX_BYTES): boolean[] | null {
  if (base > limit) return null;
  const keep = sizes.map((s) => s !== undefined);
  let total = base + sizes.reduce<number>((sum, s) => sum + (s ?? 0), 0);
  const largest = sizes.map((s, i) => ({ s: s ?? 0, i })).sort((a, b) => b.s - a.s);
  for (const { s, i } of largest) {
    if (total <= limit) break;
    if (!keep[i]) continue;
    keep[i] = false;
    total -= s;
  }
  return keep;
}

/**
 * How a shared page fits `limit`: its images first, as if it had no card (each step of IMAGE_STEPS smaller,
 * `sizesAt(step)` their sizes then, undefined for one that could not be read; then the largest left out),
 * and its card only when there is room left for it: a picture of the conversation is worth more on the page
 * than in a preview, which shows the website's card without it. `base`: the page without its images or card.
 * Null when not even that fits.
 */
export function fitSharePage(o: {
  base: number;
  card: number;
  steps: number;
  sizesAt(step: number): (number | undefined)[];
  limit?: number;
}): { step: number; keep: boolean[]; card: boolean } | null {
  const limit = o.limit ?? SHARE_MAX_BYTES;
  if (o.base > limit) return null;
  let step = 0;
  let sizes: (number | undefined)[] = [];
  for (; step < o.steps; step++) {
    sizes = o.sizesAt(step);
    if (sizes.reduce<number>((sum, s) => sum + (s ?? 0), o.base) <= limit) break;
  }
  step = Math.min(step, o.steps - 1);
  const keep = keepImages(o.base, sizes, limit)!;
  const total = sizes.reduce<number>((sum, s, i) => sum + (keep[i] ? (s ?? 0) : 0), o.base);
  return { step, keep, card: o.card > 0 && total + o.card <= limit };
}

/**
 * Nothing on a shared page loads from anywhere: no scripts, and only styles and images it holds. (In
 * Harness Relay's viewer too, site/share/, whose frame runs no script anyway; and on
 * gistpreview.github.io, which writes the page into its own, for shares made before the viewer.)
 */
export const SHARE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

/**
 * The bar at the foot of a shared page, where the composer is in the app: Harness Relay's logo and
 * name, its tagline, and when the page was shared with a link icon beside it. The logo and the icon
 * both link to Harness Relay's website (`siteLabel` names it for the icon, which has no text).
 */
export function shareFooter(o: { logo: string; icon: string; tagline: string; note: string; siteLabel: string }): string {
  const link = (cls: string, inner: string, label?: string) =>
    `<a class="${cls}" href="${HARNESS_RELAY_URL}" target="_blank" rel="noopener noreferrer"${
      label ? ` aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}"` : ''
    }>${inner}</a>`;
  return (
    '<footer class="share-brand">' +
    link('share-brand-name', `${o.logo}<span>Harness Relay</span>`) +
    `<span class="share-brand-tagline">${escapeHtml(o.tagline)}</span>` +
    // Together, so the icon stays beside the time when the bar wraps.
    `<span class="share-brand-shared"><span class="share-brand-note">${escapeHtml(o.note)}</span>` +
    link('share-brand-site', o.icon, o.siteLabel) +
    '</span></footer>'
  );
}

/** The start of a card's data URL: a PNG, in base64 (share-link/worker.ts serves nothing else as one). */
export const SHARE_CARD_PREFIX = 'data:image/png;base64,';

/**
 * The whole page: the app's styles in it (and SHARE_CSS), the chat as `body` (HTML), and the title of the
 * conversation. What link previews show of it goes before the styles, where the share links read it
 * (share-link/worker.ts, which reads only the start of the page): its `description` (`shareSummary()`),
 * and its `card`, a PNG as a data URL (`drawShareCard()`), in `<meta name="share-card">`.
 */
export function shareDocument(o: {
  lang: string;
  title: string;
  css: string;
  body: string;
  kind?: 'project';
  icon?: string;
  description?: string;
  card?: string;
}): string {
  // A stylesheet cannot end the <style> element early.
  const css = o.css.replace(/<\/style/gi, '<\\/style');
  const icon = o.icon?.startsWith('data:') ? `<link rel="icon" href="${escapeHtml(o.icon)}">` : '';
  const kind = o.kind === 'project' ? '<meta name="share-kind" content="project">' : '';
  const description = o.description?.trim() ? `<meta name="description" content="${escapeHtml(o.description.trim())}">` : '';
  // Base64 alone after the prefix: nothing in it can end the attribute.
  const card =
    o.card?.startsWith(SHARE_CARD_PREFIX) && /^[A-Za-z0-9+/]+={0,2}$/.test(o.card.slice(SHARE_CARD_PREFIX.length))
      ? `<meta name="share-card" content="${o.card}">`
      : '';
  return [
    '<!doctype html>',
    `<html lang="${escapeHtml(o.lang)}">`,
    '<head>',
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${SHARE_CSP}">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="referrer" content="no-referrer">',
    // Anyone with the link can open it, but it is for those it was given to: never in a search engine's
    // results, nor its links followed from here. (The viewer says so for its own page too, as
    // gistpreview, which writes it into its own page, leaves this for crawlers that run scripts.)
    '<meta name="robots" content="noindex, nofollow">',
    '<meta name="generator" content="Harness Relay">',
    kind,
    `<title>${escapeHtml(o.title)} · Harness Relay</title>`,
    description,
    card,
    icon,
    `<style>${css}\n${SHARE_CSS}</style>`,
    '</head>',
    `<body><div id="root" class="share-page">${o.body}</div></body>`,
    '</html>',
    '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** A share's files gist on GitHub (only github.com gists are kept: the viewer reads no other). */
export function filesGistUrl(id: string): string {
  return `https://gist.github.com/${id}`;
}

/** What a share holds, for the list in Settings: a project (overview or with task pages), the whole conversation, or up to one reply. */
export function shareScope(s: Pick<SharedPage, 'kind' | 'tasks' | 'upTo'>, t: Messages): string {
  if (s.kind === 'project') return s.tasks ? t.share.list.projectTasks(s.tasks) : t.share.list.projectOverview;
  return s.upTo ? t.share.list.upTo(s.upTo.agentName) : t.share.list.whole;
}

/** Where to sign in to, or create an account for, GitHub when the GitHub CLI is signed out or missing. */
export const GH_LINKS = {
  login: 'https://cli.github.com/manual/gh_auth_login',
  signup: 'https://github.com/signup',
};

/**
 * What `GhHelp` shows for a GitHub CLI problem (`GH_MISSING` or `GH_SIGNED_OUT`), and once
 * `GhSignIn` succeeds (`signedIn`). A missing `gh` always routes to Settings → Tools → Common apps →
 * GitHub (`itemHref('github')`) to install and sign in there without terminal commands; a signed-out
 * `gh` offers inline sign-in plus the terminal command fallback.
 */
export type GhHelpView =
  | { mode: 'signed-in'; settingsItem: undefined; showSignIn: false; showTerminalLogin: false }
  | { mode: 'install-in-settings'; settingsItem: 'github'; showSignIn: false; showTerminalLogin: false }
  | { mode: 'sign-in'; settingsItem: undefined; showSignIn: true; showTerminalLogin: true };

export function ghHelpView(problem: typeof GH_MISSING | typeof GH_SIGNED_OUT, signedIn: boolean): GhHelpView {
  if (signedIn) return { mode: 'signed-in', settingsItem: undefined, showSignIn: false, showTerminalLogin: false };
  if (problem === GH_MISSING) {
    return { mode: 'install-in-settings', settingsItem: 'github', showSignIn: false, showTerminalLogin: false };
  }
  return { mode: 'sign-in', settingsItem: undefined, showSignIn: true, showTerminalLogin: true };
}

/**
 * The command that signs gh in on the computer that serves this page (`hostname`, the page's own). In
 * a GitHub codespace (its forwarded address, `*.app.github.dev`) `gh auth login` refuses to keep a
 * sign-in while the token Codespaces gives every program (`GITHUB_TOKEN`) is set, and that token
 * cannot make gists: the server's gh leaves it out (`ghEnv`), and the sign-in is made without it.
 */
export function ghLoginCommand(hostname: string): string {
  return /\.app\.github\.dev$/i.test(hostname) ? 'env -u GITHUB_TOKEN gh auth login' : 'gh auth login';
}

/** Whether an error from the share routes is about the GitHub CLI: not installed, or not signed in. */
export function ghProblem(e: unknown): typeof GH_MISSING | typeof GH_SIGNED_OUT | undefined {
  const code = typeof e === 'object' && e !== null && 'code' in e ? (e as { code?: unknown }).code : undefined;
  return code === GH_MISSING || code === GH_SIGNED_OUT ? code : undefined;
}

// --- The files a shared page links to --------------------------------------------------

/**
 * The file a link of the chat downloads (a FileLink: `/api/conversations/<id>/messages/<reply>/download?path=…`),
 * when it is one of this conversation's. Undefined for any other link.
 */
export function fileRefOf(href: string | null, convId: string): ShareFileRef | undefined {
  if (!href?.startsWith('/api/')) return undefined;
  let url: URL;
  try {
    url = new URL(href, 'http://relay.invalid');
  } catch {
    return undefined;
  }
  const m = /^\/api\/conversations\/([^/]+)\/messages\/([^/]+)\/download$/.exec(url.pathname);
  const path = url.searchParams.get('path');
  if (!m || !path) return undefined;
  try {
    return decodeURIComponent(m[1]!) === convId ? { messageId: decodeURIComponent(m[2]!), path } : undefined;
  } catch {
    return undefined;
  }
}

/** The same link: from the same reply, by the same path. */
export const fileRefKey = (r: ShareFileRef): string => `${r.messageId}\n${r.path}`;

/** The files the links (hrefs, in order) download, each link once, at most `max` of them. */
export function fileRefsOf(hrefs: (string | null)[], convId: string, max = SHARE_FILE_LINKS_MAX): ShareFileRef[] {
  const seen = new Set<string>();
  const refs: ShareFileRef[] = [];
  for (const href of hrefs) {
    const ref = fileRefOf(href, convId);
    if (!ref || seen.has(fileRefKey(ref))) continue;
    seen.add(fileRefKey(ref));
    refs.push(ref);
    if (refs.length >= max) break;
  }
  return refs;
}

/** What the files chosen come to, and the limit they are over (if any). */
export function fileSelection(files: ShareFileInfo[], chosen: boolean[]): { count: number; bytes: number; over?: 'count' | 'bytes' } {
  let count = 0;
  let bytes = 0;
  files.forEach((f, i) => {
    if (!chosen[i] || f.problem) return;
    count++;
    bytes += f.size ?? 0;
  });
  const over = count > SHARE_FILES_MAX ? 'count' : bytes > SHARE_FILES_MAX_BYTES ? 'bytes' : undefined;
  return over ? { count, bytes, over } : { count, bytes };
}

/**
 * The files chosen, once the server has checked them (`next`): a file seen before (by its path) keeps
 * the user's choice from `before`, while it can go along. A new one is chosen when it can go along,
 * does not look secret, and still fits in SHARE_FILES_MAX and SHARE_FILES_MAX_BYTES with those chosen.
 */
export function nextFileSelection(next: ShareFileInfo[], before?: { list: ShareFileInfo[]; chosen: boolean[] }): boolean[] {
  // Only a file that could be chosen was chosen or left out by the user.
  const was = new Map<string, boolean>();
  before?.list.forEach((f, i) => !f.problem && was.set(f.path, Boolean(before.chosen[i])));
  const kept = next.map((f) => (f.problem ? false : was.get(f.path)));
  let count = 0;
  let bytes = 0;
  kept.forEach((k, i) => {
    if (!k) return;
    count++;
    bytes += next[i]!.size ?? 0;
  });
  return next.map((f, i) => {
    const k = kept[i];
    if (k !== undefined) return k;
    if (looksSecret(f.name) || count >= SHARE_FILES_MAX || bytes + (f.size ?? 0) > SHARE_FILES_MAX_BYTES) return false;
    count++;
    bytes += f.size ?? 0;
    return true;
  });
}

/** The files chosen when the dialog opens (see nextFileSelection). */
export function defaultFileSelection(files: ShareFileInfo[]): boolean[] {
  return nextFileSelection(files);
}

/** The links to the files chosen (`files[i].refs` name places in `refs`), in the order of `refs`. */
export function chosenFileRefs(refs: ShareFileRef[], files: ShareFileInfo[], chosen: boolean[]): ShareFileRef[] {
  const picked = new Set<number>();
  files.forEach((f, i) => {
    if (chosen[i] && !f.problem) f.refs.forEach((r) => picked.add(r));
  });
  return refs.filter((_, i) => picked.has(i));
}

/** A link of the chat, as a shared page sees it: where it goes, whether it is a FileLink, and whether a part the page leaves out holds it. */
export interface ShareAnchor {
  href: string | null;
  fileLink: boolean;
  dropped: boolean;
}

/**
 * What a shared page makes of a link: `gone` with a part it leaves out; `file`, a link to a file that
 * goes along, pointing at its placeholder, without `download` (the file is on another site then, where
 * a browser would not heed it); `link`, a web or mail address that stays; else `text` (a file left
 * behind, or a link into the app). A file left behind loses its download icon too (`icon: false`): it
 * cannot be downloaded from the page.
 */
export type AnchorPlan = { as: 'gone' } | { as: 'text'; icon?: false } | { as: 'link'; href: string; remove: string[]; file: boolean };

/** What the page makes of `a`, `files` being the links to the files that go along, their places their placeholders' numbers (or mapped by `fileIndex`). */
export function anchorPlan(a: ShareAnchor, convId: string, files: ShareFileRef[], fileIndex?: (ref: ShareFileRef) => number): AnchorPlan {
  if (a.dropped) return { as: 'gone' };
  if (a.fileLink) {
    const ref = fileRefOf(a.href, convId);
    const n = ref ? (fileIndex ? fileIndex(ref) : files.findIndex((f) => fileRefKey(f) === fileRefKey(ref))) : -1;
    if (n >= 0) return { as: 'link', href: shareFileHref(n), remove: ['download'], file: true };
    // A file left behind (or one this page cannot point at): plain text, without the download icon.
    if (ref) return { as: 'text', icon: false };
  }
  return linkKept(a.href) ? { as: 'link', href: a.href!, remove: [], file: false } : { as: 'text' };
}

/** How many links on the page point at files that go along: each leaves room for its address on GitHub. */
export function fileLinkRoom(plans: AnchorPlan[]): number {
  return plans.filter((p) => p.as === 'link' && p.file).length * SHARE_FILE_URL_MAX;
}

/** The files the page's links download (FileLinks outside the parts it leaves out), each link once, in order. */
export function linkedFileRefs(anchors: ShareAnchor[], convId: string): ShareFileRef[] {
  return fileRefsOf(
    anchors.filter((a) => a.fileLink && !a.dropped).map((a) => a.href),
    convId,
  );
}
