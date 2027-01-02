// Makes the page a shared conversation is: a copy of the chat as it is on screen (its header and
// messages), without tool calls, thinking and the app's buttons, with the app's styles and its images
// in it, so it shows the same anywhere. Links to the files that go along with it (into a gist of their own) hold
// placeholders the server fills in. The parts that need no DOM are in share.ts.

import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  isBuiltinProvider,
  LEAD_SKILL_AGENT_ID,
  providerLabel,
  SHARE_MAX_BYTES,
  isFolderAttachment,
  isInlineImage,
  type AgentConfig,
  type ChatMessage,
  type ProviderStatus,
  type ReviewKind,
  type RunPause,
  type ShareFileRef,
  type SideFollowUpMessage,
  type SideFollowUpThread,
} from '../shared/types';
import { askingReplies } from '../shared/ask';
import { sharedMemberProfileLinked } from '../shared/avatar';
import { highlightsByReply } from '../shared/review';
import { api } from './api';
import { resolveMemberProfileView, type MemberProfileTarget, type MemberProfileView } from './avatars';
import { flagged, leadCut, sharedReplyFolds, sharedRoundDigest } from './focus';
import './focus.css';
import { formatSideFollowUpMeta, hasSideFollowUpMeta } from './sideFollowUp';
import { formatBytes, modelSummary } from './util';
import { fileName, isAudio, isVideo } from '../shared/media';
import { remarkMath } from '../shared/math';
import { sideFollowUpElementId, sideFollowUpShareThreads } from '../shared/sideFollowUp';
import { Logo } from './components/Logo';
import { LinkIcon } from './components/icons';
import { rehypePlugins, remarkRelay, type HtmlNode } from './markdownPlugins';
import type { Messages } from './i18n';
import { markdownSettled } from './markdownGate';
import { formulaOf, quoteFinder, replyElementId, reviewElementId } from './review';
import { drawShareCard } from './shareCard';
import {
  IMAGE_STEPS,
  SHARE_CSS,
  SHARE_DECISIONS,
  SHARE_DROP,
  SHARE_FOCUS_FOLD,
  SHARE_FOLD,
  SHARE_PLAN_FOLD,
  SHARE_KEEP_BUTTONS,
  SHARE_WIDEST,
  anchorPlan,
  byteLength,
  fileLinkRoom,
  fitSharePage,
  cssWithoutKatex,
  escapeHtml,
  SHARE_LONG_MATH,
  linkedFileRefs,
  type ShareAnchor,
  type SharedReplyFoldEntry,
  messageElements,
  messagesUpTo,
  shareAgents,
  shareDecision,
  shareDocument,
  shareFocusDigest,
  shareFocusFolds,
  shareFooter,
  shareInfoBar,
  shareMemberProfileModal,
  shareQuotes,
  shareReviewLinks,
  shareRoleFolds,
  shareSideFollowUpPanel,
  shareSummary,
} from './share';

export interface SharePage {
  html: string;
  /** Images were made smaller to fit. */
  shrunk: boolean;
  /** Images left out to fit (or that could not be read). */
  dropped: number;
}

/** Why a page could not be made, in words for the user. */
export class SharePageError extends Error {}

/** The page is too large even without images; `bytes` is its size. */
export class ShareTooLargeError extends Error {
  constructor(public bytes: number) {
    super(`shared page of ${bytes} bytes`);
  }
}

/** Every rule of the app's stylesheets, but KaTeX's (`cssWithoutKatex`: formulas are MathML there). */
export function appCss(): string {
  const rules: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      rules.push(...cssWithoutKatex(Array.from(sheet.cssRules)));
    } catch {
      /* a stylesheet from another origin cannot be read; the app has none */
    }
  }
  return rules.join('\n');
}

/** The Harness Relay mark as SVG markup. */
export function svgOf(node: React.ReactNode): string {
  const box = document.createElement('div');
  const root = createRoot(box);
  flushSync(() => root.render(node));
  const svg = box.innerHTML;
  root.unmount();
  return svg;
}

/** `el` replaced by a <span> with its classes and children (a button or link that does nothing here). */
function toSpan(el: Element): void {
  const span = document.createElement('span');
  const cls = el.getAttribute('class');
  if (cls) span.className = cls;
  const sideThread = el.getAttribute('data-side-follow-up-thread');
  if (sideThread) span.setAttribute('data-side-follow-up-thread', sideThread);
  const memberProfile = el.getAttribute('data-member-profile');
  if (memberProfile) span.setAttribute('data-member-profile', memberProfile);
  const ariaLabel = el.getAttribute('aria-label');
  if ((sideThread || memberProfile) && ariaLabel) span.setAttribute('aria-label', ariaLabel);
  span.append(...Array.from(el.childNodes));
  el.replaceWith(span);
}

function placeholder(text: string): HTMLElement {
  const span = document.createElement('span');
  span.className = 'media-missing';
  span.textContent = text;
  return span;
}

/**
 * Marks the inline formulas of `copies` (the messages a page holds, copied from the chat's `items`, the
 * same one at the same index) that have a part wider than SHARE_LONG_MATH, measured in the chat, as long
 * (`math-long`), and leaves out whether one is too wide for the chat now (`math-wide`, MathTex's): the
 * shared page lets a long one wrap and scroll by itself, at whatever width it is read.
 */
function markLongMath(items: Element[], copies: Element[]): void {
  copies.forEach((copy, i) => {
    const copied = copy.querySelectorAll('.math-inline');
    items[i]?.querySelectorAll('.math-inline').forEach((math, j) => {
      const copy = copied[j];
      if (!copy) return;
      copy.classList.remove('math-wide');
      const parts = Array.from(math.querySelectorAll('.katex-html > .katex-base'));
      if (parts.some((part) => part.getBoundingClientRect().width > SHARE_LONG_MATH)) copy.classList.add('math-long');
    });
  });
}

/**
 * Each formula KaTeX typeset, as the MathML KaTeX made beside its HTML: the browser draws MathML by
 * itself, while KaTeX's HTML needs KaTeX's fonts, which a shared page may not load (SHARE_CSP).
 */
function mathAsMathml(root: HTMLElement): void {
  root.querySelectorAll('.math .katex').forEach((katex) => {
    const math = katex.querySelector('.katex-mathml > math');
    if (math) (katex.closest('.katex-display') ?? katex).replaceWith(math);
  });
}

/** A link of the chat as anchorPlan() takes it. */
const anchorOf = (a: Element, dropped: boolean): ShareAnchor => ({
  href: a.getAttribute('href'),
  fileLink: a.classList.contains('file-link'),
  dropped,
});

/**
 * Whether each role (`.role-text`) of `copies` (the messages a page holds, copied) is too long for its
 * lines however wide a screen shows it, keyed by role. Measured in this browser: the messages with
 * roles are laid out with the app's styles (`css`), in the page's language (`lang`), in a window
 * SHARE_WIDEST wide that no one sees, as
 * the shared page lays them out on a wide screen (the chat's column at its widest, no narrow layout's
 * rules), each role folded as RoleText folds it. A role that could not be measured is left out.
 */
function rolesTooLong(copies: Element[], css: string, lang: string): Map<Element, boolean> {
  const long = new Map<Element, boolean>();
  const roleBoxes = (el: Element) => Array.from(el.querySelectorAll(`.${SHARE_FOLD.box}`));
  const withRoles = copies.filter((el) => roleBoxes(el).length > 0);
  if (withRoles.length === 0) return long;
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.cssText = `position: fixed; top: 0; left: -100000px; width: ${SHARE_WIDEST}px; height: 400px; border: 0; visibility: hidden; pointer-events: none;`;
  document.body.append(frame);
  try {
    const doc = frame.contentDocument;
    if (!doc?.head || !doc.body) return long;
    // In the page's language, as the page has it: some browsers break lines of Chinese by it.
    doc.documentElement.lang = lang;
    const style = doc.createElement('style');
    style.textContent = css;
    doc.head.append(style);
    // As the shared page nests them; no images or media, which cannot change how wide a role is.
    const inner = doc.createElement('div');
    inner.className = 'messages-inner';
    for (const el of withRoles) {
      const detached = el.cloneNode(true) as Element;
      detached.querySelectorAll('img, video, audio, iframe, script, object, embed').forEach((m) => m.remove());
      const copy = doc.importNode(detached, true);
      inner.append(copy);
    }
    const scroller = doc.createElement('div');
    scroller.className = 'messages';
    const chat = doc.createElement('div');
    chat.className = 'chat';
    const root = doc.createElement('div');
    root.id = 'root';
    root.className = 'share-page';
    scroller.append(inner);
    chat.append(scroller);
    root.append(chat);
    doc.body.append(root);
    // The same roles, in the same order.
    const laidOut = roleBoxes(inner);
    withRoles.flatMap(roleBoxes).forEach((box, i) => {
      const text = laidOut[i]?.querySelector('p');
      if (!text) return;
      text.classList.add(SHARE_FOLD.folded); // also a role open on screen
      if (text.clientWidth > 0) long.set(box, text.scrollHeight > text.clientHeight + 1);
    });
    return long;
  } finally {
    frame.remove();
  }
}

/**
 * Records each copied `<img>`'s rendered dimensions from the live chat DOM so off-screen layout
 * measurement (`measureFocusLeads`) knows image heights without making any network requests.
 */
function captureImageDims(items: Element[], copies: Element[]): WeakMap<Element, { width: number; height: number }> {
  const dims = new WeakMap<Element, { width: number; height: number }>();
  copies.forEach((copy, i) => {
    const copiedImgs = copy.querySelectorAll('img');
    items[i]?.querySelectorAll('img').forEach((img, j) => {
      const target = copiedImgs[j];
      if (!target) return;
      const rect = img.getBoundingClientRect();
      const width = rect.width > 0 ? rect.width : img.naturalWidth;
      const height = rect.height > 0 ? rect.height : img.naturalHeight;
      if (width > 0 && height > 0) dims.set(target, { width, height });
    });
  });
  return dims;
}

/**
 * Measures each eligible shared agent reply's `.focus-answer > .markdown` in an off-screen iframe
 * `SHARE_WIDEST` wide (the shared page's widest column, matching `rolesTooLong`), returning its
 * `leadCut` (undefined when the answer fits without cutting). Replaces non-data images with sized
 * placeholders so measurement makes zero network requests.
 */
function measureFocusLeads(
  candidates: HTMLElement[],
  css: string,
  lang: string,
  imageDims: WeakMap<Element, { width: number; height: number }>,
): Map<HTMLElement, { cut: number; masked: boolean }> {
  const leads = new Map<HTMLElement, { cut: number; masked: boolean }>();
  if (candidates.length === 0) return leads;
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  // Kept at (0, 0) rather than off-screen: WebKit skips viewport layout (`clientWidth = 0`) for an
  // iframe clipped completely outside `body { overflow: clip }`. Removed synchronously before paint.
  frame.style.cssText = `position: fixed; top: 0; left: 0; width: ${SHARE_WIDEST}px; height: 800px; border: 0; visibility: hidden; opacity: 0; pointer-events: none; z-index: -1;`;
  document.body.append(frame);
  try {
    const doc = frame.contentDocument;
    if (!doc) return leads;
    // Standards mode so block heights and line-heights match the rendered shared page (`<!doctype html>`).
    doc.open();
    doc.write('<!doctype html><html><head></head><body></body></html>');
    doc.close();
    if (!doc.head || !doc.body) return leads;
    doc.documentElement.lang = lang;
    const style = doc.createElement('style');
    style.textContent = `${css}\n${SHARE_CSS}`;
    doc.head.append(style);
    const inner = doc.createElement('div');
    inner.className = 'messages-inner';
    const laidOut: HTMLElement[] = [];
    for (const el of candidates) {
      const detached = el.cloneNode(true) as HTMLElement;
      detached.classList.remove('focus-folded');
      detached.querySelectorAll(`.${SHARE_FOCUS_FOLD.answer}`).forEach((ans) => {
        ans.classList.remove(SHARE_FOCUS_FOLD.cut, SHARE_FOCUS_FOLD.masked);
        (ans as HTMLElement).style.removeProperty('--focus-cut');
      });
      detached.querySelectorAll('video, audio, iframe, script, object, embed').forEach((m) => m.remove());
      const origImgs = Array.from(el.querySelectorAll('img'));
      Array.from(detached.querySelectorAll('img')).forEach((img, j) => {
        const d = imageDims.get(origImgs[j]!);
        if (d && d.width > 0 && d.height > 0) {
          const box = document.createElement('span');
          box.style.cssText = `display:inline-block;max-width:100%;width:${d.width}px;height:${d.height}px;`;
          img.replaceWith(box);
        } else if (!img.getAttribute('src')?.startsWith('data:')) {
          img.remove();
        }
      });
      const copy = doc.importNode(detached, true) as HTMLElement;
      inner.append(copy);
      laidOut.push(copy);
    }
    const scroller = doc.createElement('div');
    scroller.className = 'messages';
    const chat = doc.createElement('div');
    chat.className = 'chat';
    const root = doc.createElement('div');
    root.id = 'root';
    root.className = 'share-page';
    root.style.width = `${SHARE_WIDEST}px`;
    scroller.append(inner);
    chat.append(scroller);
    root.append(chat);
    doc.body.append(root);
    candidates.forEach((reply, i) => {
      const md = laidOut[i]?.querySelector<HTMLElement>(`.${SHARE_FOCUS_FOLD.answer} > .markdown`);
      if (!md) return;
      const rect = md.getBoundingClientRect();
      if (!(rect.width > 0)) return;
      const blocks = Array.from(md.children, (c) => {
        const r = c.getBoundingClientRect();
        return { top: r.top - rect.top, bottom: r.bottom - rect.top };
      });
      const cut = leadCut(blocks, rect.height);
      if (cut) leads.set(reply, cut);
    });
    return leads;
  } finally {
    frame.remove();
  }
}

/**
 * Applies default key-points folding to every eligible agent reply on a shared page, using the
 * post-`strip()` DOM (so dropped tool calls/approvals/todos do not trigger empty toggles) and
 * measuring tall answers at the shared page's widest column width.
 */
function applyShareFocusFolds(
  page: HTMLElement,
  allMessages: readonly ChatMessage[],
  range: readonly ChatMessage[],
  css: string,
  lang: string,
  t: Messages,
  o: {
    pause?: Pick<RunPause, 'askers'>;
    imageDims: WeakMap<Element, { width: number; height: number }>;
  },
): void {
  const marks = highlightsByReply(range);
  const waitingIds = new Set(askingReplies(allMessages, o.pause).map((m) => m.id));
  const msgByDomId = new Map<string, ChatMessage>();
  for (const m of range) {
    if (m.author.kind === 'agent') msgByDomId.set(replyElementId(m.id), m);
  }
  const replies = Array.from(page.querySelectorAll<HTMLElement>('.msg-agent'));
  const candidates: HTMLElement[] = [];
  const prepared: {
    reply: HTMLElement;
    body: HTMLElement;
    answer?: HTMLElement;
    actions?: HTMLElement;
    facts: SharedReplyFoldEntry['facts'];
  }[] = [];

  for (const reply of replies) {
    const body = reply.querySelector<HTMLElement>(':scope > .msg-body');
    if (!body) continue;
    const answer = body.querySelector<HTMLElement>(`:scope > .${SHARE_FOCUS_FOLD.answer}`) ?? undefined;
    const actions = body.querySelector<HTMLElement>(':scope > .msg-actions') ?? undefined;
    const msg = msgByDomId.get(reply.id);
    const hasVisibleDetail = Array.from(body.querySelectorAll(`.${SHARE_FOCUS_FOLD.detail}`)).some((el) =>
      Boolean(el.textContent?.trim() || el.querySelector('img, svg, math, table, hr, pre')),
    );
    const facts: SharedReplyFoldEntry['facts'] = msg
      ? {
          isAgent: msg.author.kind === 'agent',
          passed: Boolean(msg.passed),
          live: msg.status === 'streaming',
          waiting: waitingIds.has(msg.id),
          flagged: flagged(marks.get(msg.id)?.highlights),
          failed: msg.status === 'error',
          hasVisibleDetail,
        }
      : {
          isAgent: false,
          passed: false,
          live: false,
          waiting: false,
          flagged: false,
          failed: false,
          hasVisibleDetail: false,
        };
    if (answer?.querySelector(':scope > .markdown') && sharedReplyFolds({ ...facts, hasLeadCut: true })) {
      candidates.push(reply);
    }
    prepared.push({ reply, body, answer, actions, facts });
  }

  const leads = measureFocusLeads(candidates, css, lang, o.imageDims);
  const entries: SharedReplyFoldEntry<HTMLElement>[] = prepared.map((item) => ({
    ...item,
    lead: leads.get(item.reply),
  }));
  shareFocusFolds(entries, { more: t.focus.showFull, less: t.focus.showLead });
}

/**
 * Inserts a clean zero-JS "This round at a glance" (`.focus-digest`) card into `list` when the
 * last round in `range` has digest content (lead review summary/note or 2+ member lines). Placed
 * immediately before the trailing lead review card when `range` ends with one (`beforeReviewId`),
 * else at the end of `list`. Omits "Needs you", the "enable lead review in Team settings" hint,
 * and the top-right "Listen" / "Spoken briefing" buttons.
 */
function attachShareFocusDigest(page: HTMLElement, list: HTMLElement, range: readonly ChatMessage[], t: Messages): void {
  const digest = sharedRoundDigest(range);
  if (!digest) return;
  const onPageReplies = new Set(
    range.filter((m) => m.author.kind === 'agent' && page.querySelector(`#${CSS.escape(replyElementId(m.id))}`)).map((m) => m.id),
  );
  const onPageReviews = new Set(
    range.filter((m) => m.review && page.querySelector(`#${CSS.escape(reviewElementId(m.id))}`)).map((m) => m.id),
  );
  const html = shareFocusDigest({
    digest,
    logo: svgOf(<Logo size={18} />),
    onPageReplies,
    onPageReviews,
    words: t.focus,
  });
  if (!html) return;
  const target = digest.beforeReviewId ? list.querySelector(`:scope > #${CSS.escape(reviewElementId(digest.beforeReviewId))}`) : null;
  if (target) target.insertAdjacentHTML('beforebegin', html);
  else list.insertAdjacentHTML('beforeend', html);
}

/**
 * A team design that can fold into one line (SHARE_PLAN_FOLD): a <details> whose summary is that line,
 * its "View team" a toggle reading "Hide" while open, over the whole design. Works both when the card
 * was folded on screen (starts closed) and when it was expanded on screen (starts open).
 */
function unfoldablePlans(root: HTMLElement, t: Messages): void {
  const makeToggle = (doc: Document) => {
    const toggle = doc.createElement('span');
    toggle.className = 'route-choice plan-unfold';
    for (const [cls, text] of [
      [SHARE_PLAN_FOLD.view, t.plan.viewTeam],
      [SHARE_PLAN_FOLD.hide, t.plan.hideTeam],
    ] as const) {
      const word = doc.createElement('span');
      word.className = cls;
      word.textContent = text;
      toggle.append(word);
    }
    return toggle;
  };
  root.querySelectorAll(`.${SHARE_PLAN_FOLD.folded}`).forEach((line) => {
    const full = line.querySelector(`:scope > .${SHARE_PLAN_FOLD.full}`);
    const copy = full?.querySelector(`.${SHARE_PLAN_FOLD.copy}`);
    if (!full || !copy) return;
    full.remove();
    copy.classList.replace(SHARE_PLAN_FOLD.copy, 'plan-card');
    const doc = line.ownerDocument;
    line.querySelector('.plan-unfold')?.replaceWith(makeToggle(doc));
    const summary = doc.createElement('summary');
    summary.className = line.className;
    summary.append(...Array.from(line.childNodes));
    const details = doc.createElement('details');
    details.className = SHARE_PLAN_FOLD.details;
    details.append(summary, copy);
    line.replaceWith(details);
  });
  root.querySelectorAll(`.${SHARE_PLAN_FOLD.summary}`).forEach((holder) => {
    const card = holder.parentElement;
    if (!card || !card.classList.contains('plan-card')) return;
    holder.remove();
    const doc = holder.ownerDocument;
    holder.querySelector('.plan-unfold')?.replaceWith(makeToggle(doc));
    const summary = doc.createElement('summary');
    summary.className = `plan-card ${SHARE_PLAN_FOLD.folded}`;
    summary.append(...Array.from(holder.childNodes));
    const details = doc.createElement('details');
    details.className = SHARE_PLAN_FOLD.details;
    details.open = true;
    card.replaceWith(details);
    details.append(summary, card);
  });
}

/**
 * Leaves out what a shared page does not show (see SHARE_DROP), and what does nothing outside the app.
 * A link to one of `files` (of conversation `convId`) points at its placeholder (see anchorPlan).
 * `long`: whether each role is too long for its lines on any screen (see shareRoleFolds).
 * Returns the room those links need for their addresses on GitHub.
 */
function strip(
  root: HTMLElement,
  t: Messages,
  convId = '',
  files: ShareFileRef[] = [],
  long = new Map<Element, boolean>(),
  fileIndex?: (ref: ShareFileRef) => number,
): number {
  unfoldablePlans(root, t);
  mathAsMathml(root);
  // The cards that waited for a decision stay, neutral and with nothing to press (shareDecision): each
  // waits in a slot of its own while the rest goes, then comes back once the buttons have gone.
  const decisions = Array.from(root.querySelectorAll(SHARE_DECISIONS.join(','))).map((card) => {
    const outbox = card.classList.contains('outbox-card');
    const html = shareDecision({
      label: card.getAttribute('aria-label') ?? '',
      icon: card.querySelector('.approval-icon')?.textContent?.trim() || (outbox ? '✉' : '⏸'),
      waited: t.share.page.waited,
      buttons: outbox
        ? [card.querySelector('.approval-actions .primary')?.textContent?.trim() || t.outbox.send, t.outbox.discard]
        : [t.approval.allow, t.approval.deny],
      copy: t.share.page.copy,
    });
    const slot = document.createElement('div');
    card.replaceWith(slot);
    return { slot, html };
  });
  root.querySelectorAll('script, iframe, object, embed, base, meta').forEach((el) => el.remove());
  root.querySelectorAll(SHARE_DROP.join(',')).forEach((el) => el.remove());
  // Roles are whole, and one too long for any screen keeps its "Show more" as a toggle that needs no script.
  const roles = Array.from(root.querySelectorAll(`.${SHARE_FOLD.box}`)).map((box) => ({ box, long: long.get(box) }));
  shareRoleFolds(roles, { more: t.message.showMore, less: t.message.showLess });
  root.querySelectorAll('button').forEach((b) => {
    if (SHARE_KEEP_BUTTONS.some((c) => b.classList.contains(c))) toSpan(b);
    else b.remove();
  });
  root.querySelectorAll('input, textarea, select').forEach((el) => el.remove());
  for (const { slot, html } of decisions) if (root.contains(slot)) slot.outerHTML = html;
  const plans = Array.from(root.querySelectorAll('a')).map((a) => {
    const plan = anchorPlan(anchorOf(a, false), convId, files, fileIndex);
    if (plan.as === 'link') {
      a.setAttribute('href', plan.href);
      plan.remove.forEach((name) => a.removeAttribute(name));
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    } else {
      // A file of this computer left behind loses its download icon; a link into the app is just text.
      if (plan.as === 'text' && plan.icon === false) a.querySelectorAll('svg').forEach((svg) => svg.remove());
      toSpan(a);
    }
    return plan;
  });
  // A player opened from a link to a video or audio file is this browser's own: the link stays.
  root.querySelectorAll('.reply-player').forEach((p) => p.remove());
  root.querySelectorAll('video').forEach((v) => v.replaceWith(placeholder(t.share.page.video(v.title || ''))));
  root.querySelectorAll('audio').forEach((a) => a.replaceWith(placeholder(t.share.page.audio(a.title || ''))));
  // A reply that was only tool calls and thinking says nothing now.
  root.querySelectorAll('.msg-agent').forEach((m) => {
    const body = m.querySelector('.msg-body');
    if (body && Array.from(body.children).every((c) => c.matches('.msg-head, .msg-actions'))) m.remove();
  });
  root.querySelectorAll('.msg-actions').forEach((a) => a.childElementCount === 0 && a.remove());
  root.querySelectorAll('.bubble.folded').forEach((b) => b.classList.remove('folded'));
  root.querySelectorAll('.team-chip.speaking').forEach((c) => c.classList.remove('speaking'));
  root.querySelectorAll('[aria-expanded], [aria-controls], [aria-pressed]').forEach((el) => {
    el.removeAttribute('aria-expanded');
    el.removeAttribute('aria-controls');
    el.removeAttribute('aria-pressed');
  });
  // Tooltips name what the app's controls do, and some hold a path on this computer (a missing image's).
  root.querySelectorAll('[title]').forEach((el) => el.removeAttribute('title'));
  return fileLinkRoom(plans);
}

/** Elements that are blocks of a reply, or hold blocks. */
const BLOCK_ELEMENTS =
  'p, div, li, ul, ol, dl, dt, dd, table, thead, tbody, tfoot, tr, td, th, pre, blockquote, h1, h2, h3, h4, h5, h6, hr';

/** Whether a text node is beside a block (the space between two list items, a paragraph and a list…). */
const besideBlock = (text: Text) => [text.previousSibling, text.nextSibling].some((n) => n instanceof Element && n.matches(BLOCK_ELEMENTS));

/**
 * Wrap the words of `range` in <mark> elements of a quote of kind `kind`, one for each text node it
 * covers, and one around each formula it covers (whose text is MathML's and KaTeX's: a mark goes in
 * neither); the first has the id `id`.
 */
function wrapQuote(range: Range, kind: ReviewKind, id: string): void {
  const doc = range.startContainer.ownerDocument ?? document;
  const root = range.commonAncestorContainer;
  const texts: Text[] = [];
  if (root.nodeType === Node.TEXT_NODE) texts.push(root as Text);
  else {
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (range.intersectsNode(n)) texts.push(n as Text);
  }
  // Where in each node, read before any is split: splitting moves the range.
  const pieces: { node: Text | Element; start: number; end: number }[] = [];
  for (const text of texts) {
    const formula = formulaOf(text);
    if (!formula) {
      const start = text === range.startContainer ? range.startOffset : 0;
      pieces.push({ node: text, start, end: text === range.endContainer ? range.endOffset : text.data.length });
    } else if (pieces[pieces.length - 1]?.node !== formula) pieces.push({ node: formula, start: 0, end: 1 });
  }
  let first = true;
  for (const { node, start, end } of pieces) {
    let words: Text | Element = node;
    if (node instanceof Text) {
      // Nothing of it, or only the space beside a block (between two list items, say), where a mark would
      // sit in a list or table. The space between two words of a paragraph, in two elements, is marked.
      if (end <= start || (!/\S/.test(node.data.slice(start, end)) && besideBlock(node))) continue;
      if (end < node.data.length) node.splitText(end);
      words = start > 0 ? node.splitText(start) : node;
    }
    const mark = doc.createElement('mark');
    mark.className = `review-quote-mark ${kind}`;
    if (first) mark.id = id;
    first = false;
    words.replaceWith(mark);
    mark.append(words);
  }
}

/**
 * The words the reviews on the page quote, marked in their replies as the chat marks them (with
 * <mark> elements: a shared page runs no script, so not with the Highlight API), the first piece of
 * each with the id its point's @name links to. Returns the ids marked.
 */
function markShareQuotes(page: HTMLElement, messages: ChatMessage[]): Set<string> {
  const marked = new Set<string>();
  for (const q of shareQuotes(messages)) {
    const reply = page.querySelector(`#${CSS.escape(replyElementId(q.replyId))}`);
    // Read again for each quote: marking one splits the reply's text nodes.
    const range = reply && quoteFinder(reply)(q.quote);
    if (!range) continue;
    wrapQuote(range, q.kind, q.id);
    marked.add(q.id);
  }
  return marked;
}

/** Each review point's @name (left as text by strip()) becomes a link to the words it quotes, or to its reply (see shareReviewLinks). */
function linkReviewPoints(page: HTMLElement, messages: ChatMessage[], marked: Set<string>): void {
  const onPage = new Set(messages.filter((m) => page.querySelector(`#${CSS.escape(replyElementId(m.id))}`)).map((m) => m.id));
  for (const link of shareReviewLinks(messages, marked, onPage)) {
    const card = page.querySelector(`#${CSS.escape(reviewElementId(link.reviewId))}`);
    const name = card?.querySelectorAll('.review-point')[link.index]?.querySelector('span.review-reply-link');
    if (!name) continue;
    const a = document.createElement('a');
    a.className = name.className;
    a.setAttribute('href', link.href);
    a.append(...Array.from(name.childNodes));
    name.replaceWith(a);
  }
}

/** Renders one side follow-up or project brief Markdown block to static HTML (synchronous, no buttons/scripts, links sanitized via `anchorPlan`) for a shared page. */
export function renderStaticMarkdown(text: string, breaks: boolean, convId: string, media?: { mediaBase: string; t: Messages }): string {
  if (!text.trim()) return '';
  const box = document.createElement('div');
  const root = createRoot(box);
  flushSync(() =>
    root.render(
      <div className="markdown">
        <ReactMarkdown
          remarkPlugins={[remarkGfm, remarkMath, [remarkRelay, { mentions: [], breaks, media: Boolean(media) }]]}
          rehypePlugins={rehypePlugins}
          components={{
            a: ({ href, children, className }) => (
              <a href={href} className={className} target="_blank" rel="noopener noreferrer">
                {children}
              </a>
            ),
            img: ({ node, alt }) => {
              const path = (node as HtmlNode | undefined)?.properties?.dataMedia;
              if (typeof path !== 'string' || !media) return null;
              const name = fileName(path);
              if (isVideo(path)) return <span className="media-missing">{media.t.share.page.video(alt || name)}</span>;
              if (isAudio(path)) return <span className="media-missing">{media.t.share.page.audio(alt || name)}</span>;
              return <img className="chat-media" src={`${media.mediaBase}?path=${encodeURIComponent(path)}`} alt={alt || name} />;
            },
          }}
        >
          {text}
        </ReactMarkdown>
      </div>,
    ),
  );
  mathAsMathml(box);
  box.querySelectorAll('button, input, textarea, select, script, iframe').forEach((el) => el.remove());
  // Enforce the exact same external-link policy as main shared messages (`anchorPlan`): local/app links become plain text.
  for (const a of Array.from(box.querySelectorAll('a'))) {
    const plan = anchorPlan(anchorOf(a, false), convId, []);
    if (plan.as === 'link') {
      a.setAttribute('href', plan.href);
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    } else {
      const span = document.createElement('span');
      if (a.className) span.className = a.className;
      span.append(...Array.from(a.childNodes));
      a.replaceWith(span);
    }
  }
  const html = box.innerHTML;
  root.unmount();
  return html;
}

function renderStaticSideAttachments(
  convId: string,
  files: NonNullable<SideFollowUpMessage['attachments']> | undefined,
  t: Messages,
): string {
  if (!files?.length) return '';
  const box = document.createElement('div');
  const root = createRoot(box);
  const images = files.filter((f) => isInlineImage(f.mimeType));
  const others = files.filter((f) => !isInlineImage(f.mimeType));
  flushSync(() =>
    root.render(
      <div className="msg-attachments">
        {images.length > 0 && (
          <div className="msg-images">
            {images.map((f) => (
              <img key={f.id} src={api.attachmentUrl(convId, f.id)} alt={f.name} />
            ))}
          </div>
        )}
        {others.map((f) => (
          <span key={f.id} className="file-chip">
            <span className="ellipsis">{f.name}</span>
            <span className="muted">
              {isFolderAttachment(f) ? t.composer.folderSize(f.files ?? 0, formatBytes(f.size)) : formatBytes(f.size)}
            </span>
          </span>
        ))}
      </div>,
    ),
  );
  const html = box.innerHTML;
  root.unmount();
  return html;
}

/**
 * Turns kept message-level follow-up pills and colored selection-follow-up `<mark>` spans into
 * zero-JS `#side-follow-up-<id>` links and appends their `:target` side-drawer panels to `page`.
 * When `memberProfiles` is provided (avatars enabled), also wires clickable character avatars and
 * names in each panel header and registers their resolved `MemberProfileView` for modal emission.
 */
function attachSideFollowUps(
  page: HTMLElement,
  convId: string | undefined,
  threads: readonly SideFollowUpThread[],
  t: Messages,
  o?: {
    agents?: readonly AgentConfig[];
    providers?: readonly ProviderStatus[];
    avatarsEnabled?: boolean;
    memberProfiles?: Map<string, MemberProfileView>;
  },
): void {
  const byId = new Map(threads.map((th) => [th.id, th]));

  // Message-level follow-up history buttons (preserved as <span class="msg-action follow-up-has-history"> by strip()).
  page.querySelectorAll('span.follow-up-has-history[data-side-follow-up-thread]').forEach((span) => {
    const threadId = span.getAttribute('data-side-follow-up-thread') ?? '';
    if (!byId.has(threadId)) {
      span.remove();
      return;
    }
    const a = document.createElement('a');
    a.className = `${span.className.replace(/\bactive\b/g, '').trim()} share-follow-up-link`;
    a.setAttribute('href', `#${sideFollowUpElementId(threadId)}`);
    const label = span.getAttribute('aria-label');
    if (label) a.setAttribute('aria-label', label);
    a.append(...Array.from(span.childNodes));
    span.replaceWith(a);
  });

  // Colored selection-follow-up <mark> spans inside reply text.
  page.querySelectorAll('mark.side-follow-up-mark[data-thread-id]').forEach((mark) => {
    const threadId = mark.getAttribute('data-thread-id') ?? '';
    mark.classList.remove('active');
    mark.removeAttribute('role');
    mark.removeAttribute('tabindex');
    mark.removeAttribute('aria-label');
    if (!byId.has(threadId)) {
      // Unwrap highlight if its thread was excluded.
      mark.replaceWith(...Array.from(mark.childNodes));
      return;
    }
    if (mark.closest('a')) return;
    const a = document.createElement('a');
    a.className = 'share-follow-up-mark-link';
    a.setAttribute('href', `#${sideFollowUpElementId(threadId)}`);
    a.append(...Array.from(mark.childNodes));
    mark.append(a);
  });

  // Append one zero-JS :target side panel per included thread.
  for (const thread of threads) {
    const resolvedConvId = convId ?? thread.conversationId;
    const messagesHtml = thread.messages.map((m) => ({
      role: m.role,
      html: m.text
        ? renderStaticMarkdown(
            m.text,
            m.role === 'user',
            resolvedConvId,
            m.role === 'agent' ? { mediaBase: api.sideFollowUpMediaBase(resolvedConvId, thread.id, m.id), t } : undefined,
          )
        : '',
      attachmentsHtml: m.role === 'user' ? renderStaticSideAttachments(resolvedConvId, m.attachments, t) : undefined,
      metaText: m.role === 'agent' && hasSideFollowUpMeta(m.meta) ? formatSideFollowUpMeta(m.meta, t.message) : undefined,
      status: m.status,
      error: m.error,
    }));
    let memberProfile:
      (Pick<MemberProfileView, 'id' | 'species' | 'outfit' | 'avatarSrc' | 'cliName'> & { inspectLabel: string }) | undefined;
    if (o?.avatarsEnabled && o.memberProfiles) {
      const isLead = thread.agentId === LEAD_SKILL_AGENT_ID;
      const matchedAgent = o.agents?.find((a) => a.id === thread.agentId);
      const view = resolveMemberProfileView(
        {
          provider: thread.provider,
          name: thread.agentName,
          role: matchedAgent?.role ?? '',
          isLead,
          modelSummary: matchedAgent ? modelSummary(matchedAgent, t) || undefined : undefined,
          providers: o.providers,
        },
        t,
      );
      o.memberProfiles.set(view.id, view);
      memberProfile = {
        id: view.id,
        species: view.species,
        outfit: view.outfit,
        avatarSrc: view.avatarSrc,
        cliName: view.cliName,
        inspectLabel: t.avatars.inspectMember(view.displayName),
      };
    }
    page.insertAdjacentHTML(
      'beforeend',
      shareSideFollowUpPanel({
        thread,
        messagesHtml,
        badge: t.sideFollowUp.shareBadge,
        selectedTextLabel: t.sideFollowUp.selectedText,
        closeLabel: t.sideFollowUp.shareClose,
        copyNote: t.share.page.copy,
        stoppedNote: t.sideFollowUp.stopped,
        memberProfile,
      }),
    );
  }
}

/**
 * Turns kept clickable member avatars and role names (`.msg-avatar-btn`, `.member-identity-btn`)
 * into zero-JS `#member-profile-<id>` links and appends one deduplicated `:target` profile modal
 * per unique member profile to `page`. Must run after `strip()` and before image inlining so the
 * modal portrait sprites are encoded into `data:` URLs alongside the conversation's own images.
 */
function attachMemberProfiles(
  page: HTMLElement,
  o: {
    avatarsEnabled: boolean;
    lookupProfile?: (id: string) => MemberProfileTarget | undefined;
    providers?: readonly ProviderStatus[];
    extraProfiles?: Map<string, MemberProfileView>;
    t: Messages;
  },
): void {
  const profiles = new Map<string, MemberProfileView>(o.extraProfiles);
  page.querySelectorAll('[data-member-profile]').forEach((el) => {
    const profileId = el.getAttribute('data-member-profile') ?? '';
    el.removeAttribute('data-member-profile');
    const rawTarget = profileId ? o.lookupProfile?.(profileId) : undefined;
    const insideLink = Boolean(el.closest('a'));
    if (!sharedMemberProfileLinked(o.avatarsEnabled, Boolean(rawTarget), insideLink) || !rawTarget) {
      el.removeAttribute('aria-label');
      return;
    }
    const target = rawTarget.providers ? rawTarget : o.providers ? { ...rawTarget, providers: o.providers } : rawTarget;
    const view = resolveMemberProfileView(target, o.t);
    profiles.set(view.id, view);
    const a = document.createElement('a');
    const cls = el.getAttribute('class') ?? '';
    a.className = `${cls} share-member-profile-link`.trim();
    a.setAttribute('href', `#${view.id}`);
    const ariaLabel = el.getAttribute('aria-label') || o.t.avatars.inspectMember(view.displayName);
    a.setAttribute('aria-label', ariaLabel);
    a.append(...Array.from(el.childNodes));
    el.replaceWith(a);
  });

  if (!o.avatarsEnabled) return;
  for (const view of profiles.values()) {
    page.insertAdjacentHTML('beforeend', shareMemberProfileModal(view, { closeLabel: o.t.common.close }));
  }
}

/** The messages a share holds, as ChatView shows them (each MessageItem is one element, in order); undefined when they cannot be told. */
function shownItems(chat: HTMLElement, messages: ChatMessage[], upTo?: string): Element[] | undefined {
  const range = messagesUpTo(messages, upTo);
  const inner = chat.querySelector('.messages-inner');
  const items = inner ? messageElements(Array.from(inner.children)) : [];
  return range && items.length === messages.length ? items.slice(0, range.length) : undefined;
}

/**
 * The files the messages a share holds link to (each FileLink, outside what a shared page leaves
 * out), each link once, in order; `convId`: the conversation's id, which their download links name.
 */
export function linkedFiles(o: { chat: HTMLElement; messages: ChatMessage[]; upTo?: string; convId: string }): ShareFileRef[] {
  const items = shownItems(o.chat, o.messages, o.upTo) ?? [];
  const dropped = SHARE_DROP.join(',');
  const anchors = items.flatMap((el) => Array.from(el.querySelectorAll('a')).map((a) => anchorOf(a, a.closest(dropped) !== null)));
  return linkedFileRefs(anchors, o.convId);
}

/** An image of the app (an attachment, a reply's image of this computer), read so it can be drawn smaller. */
async function load(src: string): Promise<HTMLImageElement | undefined> {
  try {
    const parsed = new URL(src, window.location.href);
    if (parsed.origin !== window.location.origin) return undefined;
    const img = new Image();
    img.src = parsed.href;
    await img.decode();
    return img.naturalWidth > 0 && img.naturalHeight > 0 ? img : undefined;
  } catch {
    return undefined; // gone, cross-origin, or not an image the browser can draw
  }
}

/**
 * Reads a same-origin character avatar sprite directly as a `data:` URL so original WebP alpha
 * transparency is preserved in both Chromium and WebKit/Safari (where `canvas.toDataURL('image/webp')`
 * is unsupported and JPEG fallback would paint a solid white background behind transparent art).
 */
async function loadAvatarDataUrl(src: string): Promise<string | undefined> {
  try {
    const parsed = new URL(src, window.location.href);
    if (parsed.origin !== window.location.origin) return undefined;
    const res = await fetch(parsed.href, { credentials: 'same-origin' });
    if (!res.ok) return undefined;
    const blob = await res.blob();
    if (!blob.size || (blob.type && !blob.type.startsWith('image/'))) return undefined;
    const mime = blob.type || (parsed.pathname.endsWith('.webp') ? 'image/webp' : 'image/png');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `data:${mime};base64,${btoa(bin)}`;
  } catch {
    return undefined;
  }
}

/** The image as a data URL no larger than `step` allows: WebP, or PNG (when preserving alpha) / JPEG otherwise. */
function encode(img: HTMLImageElement, step: { max: number; quality: number }, preserveAlpha = false): string | undefined {
  try {
    const scale = Math.min(1, step.max / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const webp = canvas.toDataURL('image/webp', step.quality);
    if (webp.startsWith('data:image/webp')) return webp;
    if (preserveAlpha) return canvas.toDataURL('image/png');
    // JPEG has no transparency: what was transparent becomes white, not black.
    ctx.globalCompositeOperation = 'destination-over';
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', step.quality);
  } catch {
    return undefined;
  }
}

/**
 * The shared page of the conversation shown in `chat` (ChatView's root element): every message, or up
 * to and including `upTo`. Throws ShareTooLargeError when it cannot fit in SHARE_MAX_BYTES. The links
 * to `files` (of conversation `convId`) point at placeholders, the n-th file's at `shareFileHref(n)`,
 * and each leaves room for the address on GitHub it gets; links to other files are plain text.
 */
export async function sharePage(o: {
  chat: HTMLElement;
  messages: ChatMessage[];
  pause?: Pick<RunPause, 'askers'>;
  agents?: readonly AgentConfig[];
  providers?: readonly ProviderStatus[];
  avatarsEnabled?: boolean;
  lookupProfile?: (id: string) => MemberProfileTarget | undefined;
  sideFollowUps?: readonly SideFollowUpThread[];
  title: string;
  upTo?: string;
  t: Messages;
  lang: string;
  convId?: string;
  files?: ShareFileRef[];
  /** Global file placeholder index override (used when sharing a project with unified cross-task file refs). */
  fileIndex?: (ref: ShareFileRef) => number;
  /** Optional zero-JS project navigation bar inserted below the top info bar (for task subpages of a shared project). */
  projectNavHtml?: string;
  /** Optional task purpose line kept at the top of the message list on a shared project task subpage. */
  taskPurpose?: string;
  /** Skip drawing the 1200×630 OG card (subpages inside a shared project do not need their own card). */
  skipCard?: boolean;
}): Promise<SharePage> {
  const { t } = o;
  const range = messagesUpTo(o.messages, o.upTo);
  if (!range) throw new SharePageError(t.share.gone);
  // A long reply still waiting for its worker shows its text plain: copied once it shows what it will.
  await markdownSettled();
  const head = o.chat.querySelector('.chat-head');
  const inner = o.chat.querySelector('.messages-inner');
  const items = inner ? messageElements(Array.from(inner.children)) : [];
  // Each MessageItem is one element, in the order of the messages.
  if (!head || items.length !== o.messages.length) throw new SharePageError(t.share.notOnScreen);
  const end = range.length;
  // A message being edited shows the edit box instead of its text.
  if (items.slice(0, end).some((el) => el.querySelector('.edit-box'))) throw new SharePageError(t.share.editing);

  const page = document.createElement('div');
  page.className = 'chat';
  const scroller = document.createElement('div');
  scroller.className = 'messages';
  const list = document.createElement('div');
  list.className = 'messages-inner';
  const copies = items.slice(0, end).map((el) => el.cloneNode(true) as Element);
  // Focus reading hides a folded reply's parts (display: none), where formulas and images measure nothing:
  // measured with every part shown, then folded again, in the same task (nothing is painted in between).
  const folded = o.chat.classList.contains('focus-reading');
  if (folded) o.chat.classList.remove('focus-reading');
  let imageDims: WeakMap<Element, { width: number; height: number }>;
  try {
    markLongMath(items, copies);
    imageDims = captureImageDims(items, copies);
  } finally {
    if (folded) o.chat.classList.add('focus-reading');
  }
  list.append(...copies);
  scroller.append(list);
  page.append(head.cloneNode(true), scroller);
  // Before strip(): the replies' text as the chat has it, where the chat found the words.
  const marked = markShareQuotes(page, range);
  const css = appCss();
  // Each link to a file grows to its address on GitHub once the server fills it in.
  const room = strip(page, t, o.convId, o.files, rolesTooLong(copies, css, o.lang), o.fileIndex);
  // After strip(), which leaves links into the page as text.
  linkReviewPoints(page, range, marked);
  // Fold each eligible member reply to its key points by default, with a zero-JS toggle to reveal details.
  applyShareFocusFolds(page, o.messages, range, css, o.lang, t, { pause: o.pause, imageDims });
  // Include "This round at a glance" when the shared range's last round has digest content (zero JS,
  // without the "enable lead review in Team settings" hint, "Needs you", or TTS/briefing buttons).
  attachShareFocusDigest(page, list, range, t);
  const avatarsEnabled = o.avatarsEnabled ?? true;
  const sideProfiles = new Map<string, MemberProfileView>();
  const includedSideFollowUps = sideFollowUpShareThreads(o.sideFollowUps, new Set(range.map((m) => m.id)));
  if (includedSideFollowUps.length || page.querySelector('.follow-up-has-history, mark.side-follow-up-mark')) {
    attachSideFollowUps(page, o.convId, includedSideFollowUps, t, {
      agents: o.agents,
      providers: o.providers,
      avatarsEnabled,
      memberProfiles: sideProfiles,
    });
  }
  attachMemberProfiles(page, {
    avatarsEnabled,
    lookupProfile: o.lookupProfile,
    providers: o.providers,
    extraProfiles: sideProfiles,
    t,
  });
  const limit = SHARE_MAX_BYTES - room;

  const now = new Date();
  const sharedOn = t.share.page.sharedOn(new Intl.DateTimeFormat(o.lang, { dateStyle: 'long' }).format(now));
  if (o.taskPurpose) {
    list.insertAdjacentHTML(
      'afterbegin',
      `<div class="msg-system task-purpose-note"><span>${escapeHtml(t.taskGroup.part.purpose(o.taskPurpose))}</span></div>`,
    );
  }
  if (o.projectNavHtml) page.insertAdjacentHTML('afterbegin', o.projectNavHtml);
  // At the top, the title, the day and that this is a copy (10.5); the foot keeps the time too.
  page.insertAdjacentHTML('afterbegin', shareInfoBar({ title: o.title, shared: sharedOn, copy: t.share.page.copy }));
  const date = new Intl.DateTimeFormat(o.lang, { dateStyle: 'medium', timeStyle: 'short' }).format(now);
  page.insertAdjacentHTML(
    'beforeend',
    shareFooter({
      logo: svgOf(<Logo size={20} />),
      icon: svgOf(<LinkIcon size={14} />),
      tagline: t.share.page.tagline,
      note: t.share.page.note(date),
      siteLabel: t.share.page.site,
    }),
  );

  // The images the page holds as data URLs (diagrams already are): left empty while the page is measured.
  const images = Array.from(page.querySelectorAll('img')).filter((img) => !img.getAttribute('src')?.startsWith('data:'));
  const sources = images.map((img) => img.src);
  const avatarHosts = images.map((img) => img.closest<HTMLElement>('.avatar-character'));
  const avatarInitials = avatarHosts.map((host) => host?.getAttribute('data-avatar-initials') ?? '');
  page.querySelectorAll('[data-avatar-initials]').forEach((el) => el.removeAttribute('data-avatar-initials'));
  for (const img of images) {
    img.removeAttribute('loading');
    img.removeAttribute('srcset');
    img.setAttribute('src', '');
  }
  const icon = document.querySelector('link[rel="icon"]')?.getAttribute('href') ?? undefined;
  // What link previews show of the page (the share links read it): what it is, and its card.
  const description = shareSummary(range, t.share.page);
  const colours = getComputedStyle(document.documentElement);
  const drawn = o.skipCard
    ? undefined
    : drawShareCard({
        title: o.title,
        label: t.share.page.card,
        shared: sharedOn,
        agents: shareAgents(range).map((p) => ({
          name: providerLabel(p),
          color: colours.getPropertyValue(isBuiltinProvider(p) ? `--${p}` : '--acp').trim() || '#71717a',
        })),
        lang: o.lang,
        font: getComputedStyle(document.body).fontFamily || 'sans-serif',
      });
  const doc = (withCard: boolean) =>
    shareDocument({ lang: o.lang, title: o.title, css, body: page.outerHTML, icon, description, card: withCard ? drawn : undefined });
  const base = byteLength(doc(false));
  if (base > limit) throw new ShareTooLargeError(base + room);

  // Deduplicate loads and encodings by unique URL; preserve WebP transparency for character avatars.
  const avatarDirectCache = new Map<string, Promise<string | undefined>>();
  const imageLoadCache = new Map<string, Promise<HTMLImageElement | undefined>>();
  const getAvatarDirect = (src: string) => {
    let p = avatarDirectCache.get(src);
    if (!p) {
      p = loadAvatarDataUrl(src);
      avatarDirectCache.set(src, p);
    }
    return p;
  };
  const getLoadedImage = (src: string) => {
    let p = imageLoadCache.get(src);
    if (!p) {
      p = load(src);
      imageLoadCache.set(src, p);
    }
    return p;
  };
  const resolved = await Promise.all(
    sources.map(async (src, i) => {
      if (avatarHosts[i]) {
        const direct = await getAvatarDirect(src);
        if (direct) return { direct };
      }
      return { img: await getLoadedImage(src), preserveAlpha: Boolean(avatarHosts[i]) };
    }),
  );

  // The images first, as if there were no card; the card only in the room they leave (fitSharePage()).
  const encodedAt: (string | undefined)[][] = [];
  const fit = fitSharePage({
    base,
    card: drawn ? byteLength(doc(true)) - base : 0,
    steps: IMAGE_STEPS.length,
    sizesAt: (step) => {
      const stepCache = new Map<string, string | undefined>();
      encodedAt[step] = resolved.map((item, i) => {
        if ('direct' in item) return item.direct;
        if (!item.img) return undefined;
        const key = `${item.preserveAlpha ? 'a:' : ''}${sources[i]}`;
        if (!stepCache.has(key)) stepCache.set(key, encode(item.img, IMAGE_STEPS[step]!, item.preserveAlpha));
        return stepCache.get(key);
      });
      return encodedAt[step]!.map((e) => e?.length);
    },
    limit,
  })!;
  const encoded = encodedAt[fit.step]!;
  let dropped = 0;
  let userImages = 0;
  images.forEach((img, i) => {
    const data = encoded[i];
    const avatarHost = avatarHosts[i];
    if (!avatarHost) userImages++;
    if (fit.keep[i] && data) {
      img.setAttribute('src', data);
    } else if (avatarHost) {
      // Degrade an unavailable/evicted character sprite to a classic initial circle rather than a media-missing label.
      avatarHost.classList.remove('avatar-character');
      for (const cls of Array.from(avatarHost.classList)) {
        if (cls.startsWith('avatar-anim-')) avatarHost.classList.remove(cls);
      }
      avatarHost.removeAttribute('data-avatar-species');
      avatarHost.removeAttribute('data-avatar-outfit');
      avatarHost.textContent = avatarInitials[i] || '?';
    } else {
      dropped++;
      img.replaceWith(placeholder(t.share.page.image(img.alt)));
    }
  });
  const html = doc(fit.card);
  if (byteLength(html) > limit) throw new ShareTooLargeError(byteLength(html) + room);
  return { html, shrunk: fit.step > 0 && userImages > dropped, dropped };
}
