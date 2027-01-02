import type { Element as HastElement, Root, RootContent, Text as HastText } from 'hast';
import { findAllQuotes, findQuoteOccurrence, texText } from '../shared/review';
import { findExistingSideFollowUp } from '../shared/sideFollowUp';
import type { MessageMeta, SideFollowUpKind, SideFollowUpMessage, SideFollowUpThread } from '../shared/types';
import { textOf, type HtmlNode } from './markdownPlugins';
import { formatDuration, formatTokens } from './util';

/** Whether a side follow-up reply has any displayable usage metadata (duration, cost, or tokens). */
export function hasSideFollowUpMeta(m?: MessageMeta): m is MessageMeta {
  return Boolean(
    m &&
    (m.durationMs !== undefined ||
      (typeof m.costUsd === 'number' && Number.isFinite(m.costUsd)) ||
      m.inputTokens !== undefined ||
      m.outputTokens !== undefined),
  );
}

/**
 * Formats a side follow-up reply's timing, cost, and token usage consistently with main-chat `MetaText`:
 * e.g. `1.2s · $0.015 · 1.2k in / 340 out`.
 */
export function formatSideFollowUpMeta(
  m: MessageMeta,
  labels: { tokensIn: (n: string) => string; tokensOut: (n: string) => string },
): string {
  const parts: string[] = [];
  if (m.durationMs !== undefined) parts.push(formatDuration(m.durationMs));
  if (typeof m.costUsd === 'number' && Number.isFinite(m.costUsd)) parts.push(`$${m.costUsd.toFixed(3)}`);
  const tokens = [
    m.inputTokens !== undefined ? labels.tokensIn(formatTokens(m.inputTokens)) : '',
    m.outputTokens !== undefined ? labels.tokensOut(formatTokens(m.outputTokens)) : '',
  ]
    .filter(Boolean)
    .join(' / ');
  if (tokens) parts.push(tokens);
  return parts.join(' · ');
}

/** Target opened in the SideFollowUpPanel: either an existing thread or a new draft anchored to a reply. */
export type SideFollowUpTarget =
  | { messageId: string; kind: 'message'; threadId?: string; autoPrompt?: string; autoKey?: number }
  | {
      messageId: string;
      kind: 'selection';
      quote: string;
      quoteOccurrence: number;
      threadId?: string;
      autoPrompt?: string;
      autoKey?: number;
    };

/** Selection highlight rendered inline inside `<Markdown>` as clickable `<mark>` elements. */
export interface SideFollowUpHighlight {
  threadId: string;
  quote: string;
  quoteOccurrence: number;
  label: string;
  active: boolean;
}

/** Inserts or updates a side follow-up thread in `threads` immutably. */
export function upsertSideFollowUpThread(
  threads: readonly SideFollowUpThread[] | undefined,
  thread: SideFollowUpThread,
): SideFollowUpThread[] {
  const list = threads ?? [];
  const i = list.findIndex((th) => th.id === thread.id);
  if (i < 0) return [...list, thread];
  const next = [...list];
  next[i] = thread;
  return next;
}

/** Inserts or updates a message inside one side follow-up thread immutably. */
export function upsertSideFollowUpMessage(
  threads: readonly SideFollowUpThread[] | undefined,
  threadId: string,
  message: SideFollowUpMessage,
): SideFollowUpThread[] {
  const list = threads ?? [];
  const i = list.findIndex((th) => th.id === threadId);
  if (i < 0) return [...list];
  const th = list[i]!;
  const mi = th.messages.findIndex((m) => m.id === message.id);
  const messages = mi < 0 ? [...th.messages, message] : th.messages.map((m, idx) => (idx === mi ? message : m));
  const next = [...list];
  next[i] = { ...th, updatedAt: Math.max(th.updatedAt, message.createdAt), messages };
  return next;
}

/** Appends a streamed text chunk to a side follow-up message immutably. */
export function appendSideFollowUpDelta(
  threads: readonly SideFollowUpThread[] | undefined,
  threadId: string,
  messageId: string,
  delta: string,
): SideFollowUpThread[] {
  const list = threads ?? [];
  const i = list.findIndex((th) => th.id === threadId);
  if (i < 0) return [...list];
  const th = list[i]!;
  const mi = th.messages.findIndex((m) => m.id === messageId);
  if (mi < 0) return [...list];
  const msg = th.messages[mi]!;
  const messages = th.messages.map((m, idx) => (idx === mi ? { ...msg, text: msg.text + delta } : m));
  const next = [...list];
  next[i] = { ...th, messages };
  return next;
}

/** Resolves the existing thread (if any) that corresponds to an open panel `target`. */
export function resolveSideFollowUpThread(
  threads: readonly SideFollowUpThread[] | undefined,
  target: SideFollowUpTarget | null,
): SideFollowUpThread | undefined {
  if (!target || !threads?.length) return undefined;
  if (target.threadId) {
    const byId = threads.find((th) => th.id === target.threadId);
    if (byId) return byId;
  }
  return target.kind === 'selection'
    ? findExistingSideFollowUp(threads, target.messageId, 'selection', target.quote, target.quoteOccurrence)
    : findExistingSideFollowUp(threads, target.messageId, 'message');
}

/** Groups a reply's side follow-up threads into whole-reply thread and selection threads. */
export function threadsForMessage(
  threads: readonly SideFollowUpThread[] | undefined,
  messageId: string,
): {
  messageThread?: SideFollowUpThread;
  selectionThreads: SideFollowUpThread[];
  all: SideFollowUpThread[];
} {
  const all = (threads ?? []).filter((th) => th.messageId === messageId && th.messages.length > 0);
  const messageThread = all.find((th) => th.kind === 'message');
  const selectionThreads = all.filter((th) => th.kind === 'selection' && Boolean(th.quote));
  return { messageThread, selectionThreads, all };
}

/** Pure helper: positions the floating text-selection action pill inside the viewport. */
export function selectionPopoverPosition(
  rect: { top: number; bottom: number; left: number; width: number },
  viewport: { width: number; height: number },
  popover: { width: number; height: number } = { width: 170, height: 40 },
  margin = 8,
): { top: number; left: number; placement: 'above' | 'below' } {
  const centerX = rect.left + rect.width / 2;
  const maxLeft = Math.max(margin, viewport.width - popover.width - margin);
  const left = Math.min(maxLeft, Math.max(margin, Math.round(centerX - popover.width / 2)));
  const aboveTop = rect.top - popover.height - margin;
  if (aboveTop >= margin) {
    return { top: Math.round(aboveTop), left, placement: 'above' };
  }
  const belowTop = Math.min(Math.max(margin, viewport.height - popover.height - margin), rect.bottom + margin);
  return { top: Math.round(belowTop), left, placement: 'below' };
}

/** Block elements separating prose spans in HAST (matches `BLOCKS` in `review.ts`). */
const HAST_BLOCKS = new Set(['p', 'li', 'td', 'th', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'blockquote', 'dt', 'dd', 'div']);

function classListOf(node: HastElement): string[] {
  const cls: unknown = node.properties?.className;
  if (Array.isArray(cls)) return cls.map(String);
  if (typeof cls === 'string') return cls.split(/\s+/).filter(Boolean);
  return [];
}

function isSkippedPre(node: HastElement): boolean {
  if (node.tagName !== 'pre') return false;
  const code = node.children.find((c): c is HastElement => c.type === 'element' && c.tagName === 'code');
  if (!code) return false;
  const classes = classListOf(code);
  return classes.includes('language-mermaid') || classes.includes('language-relay-ui') || classes.includes('language-relay-html');
}

function isMathCode(node: HastElement): boolean {
  return node.tagName === 'code' && classListOf(node).includes('language-math');
}

interface HastPart {
  kind: 'text' | 'math';
  node: HastText | HastElement;
  parent: Root | HastElement;
  inLink: boolean;
}

function makeMarkNode(h: SideFollowUpHighlight, children: RootContent[], inLink: boolean): HastElement {
  return {
    type: 'element',
    tagName: 'mark',
    properties: {
      className: h.active ? ['side-follow-up-mark', 'active'] : ['side-follow-up-mark'],
      dataThreadId: h.threadId,
      title: h.label,
      ...(inLink ? {} : { role: 'button', tabIndex: 0, 'aria-label': h.label }),
    },
    children: children as HastElement['children'],
  };
}

/**
 * Pure HAST transform that wraps matched selection follow-up passages in `<mark class="side-follow-up-mark">`
 * elements. Clones the input tree so cached `markdownGate` trees are never mutated, handles multiple and
 * overlapping highlights without nested `<mark>` elements, and preserves KaTeX math `<code>` nodes intact.
 */
export function markSideFollowUpsInHast(tree: Root, highlights: readonly SideFollowUpHighlight[]): Root {
  if (!highlights.length) return tree;
  const copy = structuredClone(tree);

  const parts: HastPart[] = [];
  const texts: string[] = [];
  const breaks: boolean[] = [];
  let currentBlock: HastElement | null = null;

  const walk = (parent: Root | HastElement, block: HastElement | null, inLink: boolean): void => {
    for (const child of parent.children) {
      if (child.type === 'text') {
        if (!child.value) continue;
        breaks.push(parts.length > 0 && block !== currentBlock);
        currentBlock = block;
        parts.push({ kind: 'text', node: child, parent, inLink });
        texts.push(child.value);
      } else if (child.type === 'element') {
        if (isSkippedPre(child)) continue;
        if (isMathCode(child)) {
          breaks.push(parts.length > 0 && block !== currentBlock);
          currentBlock = block;
          parts.push({ kind: 'math', node: child, parent, inLink });
          texts.push(texText(textOf(child as unknown as HtmlNode)));
          continue;
        }
        const nextBlock = HAST_BLOCKS.has(child.tagName) ? child : block;
        const nextLink = inLink || child.tagName === 'a';
        walk(child, nextBlock, nextLink);
      }
    }
  };
  walk(copy, null, false);
  if (!parts.length) return copy;

  // Map each part index -> intervals covered by highlights.
  const intervalsByPart = new Map<number, { start: number; end: number; highlight: SideFollowUpHighlight }[]>();
  for (const h of highlights) {
    const span = findQuoteOccurrence(texts, h.quote, breaks, h.quoteOccurrence);
    if (!span) continue;
    for (let p = span.start.part; p <= span.end.part; p++) {
      const part = parts[p]!;
      const len = part.kind === 'text' ? (part.node as HastText).value.length : 1;
      const start = part.kind === 'text' ? (p === span.start.part ? span.start.offset : 0) : 0;
      const end = part.kind === 'text' ? (p === span.end.part ? span.end.offset : len) : 1;
      if (end <= start) continue;
      const list = intervalsByPart.get(p);
      if (list) list.push({ start, end, highlight: h });
      else intervalsByPart.set(p, [{ start, end, highlight: h }]);
    }
  }
  if (!intervalsByPart.size) return copy;

  // Replace nodes cleanly per parent so sibling indices never drift.
  const replacements = new Map<RootContent, RootContent[]>();
  for (const [p, intervals] of intervalsByPart) {
    const part = parts[p]!;
    if (part.kind === 'math') {
      const chosen = intervals.find((x) => x.highlight.active)?.highlight ?? intervals[0]!.highlight;
      replacements.set(part.node, [makeMarkNode(chosen, [part.node], part.inLink)]);
      continue;
    }
    const text = (part.node as HastText).value;
    const points = new Set<number>([0, text.length]);
    for (const iv of intervals) {
      points.add(Math.max(0, Math.min(text.length, iv.start)));
      points.add(Math.max(0, Math.min(text.length, iv.end)));
    }
    const sorted = [...points].sort((a, b) => a - b);
    const out: RootContent[] = [];
    for (let i = 0; i < sorted.length - 1; i++) {
      const a = sorted[i]!;
      const b = sorted[i + 1]!;
      if (b <= a) continue;
      const slice = text.slice(a, b);
      const covering = intervals.filter((iv) => iv.start <= a && iv.end >= b);
      if (!covering.length) {
        out.push({ type: 'text', value: slice });
      } else {
        const chosen = covering.find((x) => x.highlight.active)?.highlight ?? covering[0]!.highlight;
        out.push(makeMarkNode(chosen, [{ type: 'text', value: slice }], part.inLink));
      }
    }
    replacements.set(part.node, out);
  }

  const touchedParents = new Set<Root | HastElement>();
  for (const p of intervalsByPart.keys()) touchedParents.add(parts[p]!.parent);
  for (const parent of touchedParents) {
    const nextChildren: RootContent[] = [];
    for (const child of parent.children) {
      const rep = replacements.get(child);
      if (rep) nextChildren.push(...rep);
      else nextChildren.push(child);
    }
    parent.children = nextChildren as HastElement['children'];
  }

  return copy;
}

/**
 * Given a browser `Range` selected inside a rendered reply (`root`), determines the 0-based
 * occurrence index of `quote` matching that selection (so repeated words highlight the exact
 * occurrence the user selected).
 */
export function selectionOccurrenceInReply(root: Element, range: Range, quote: string): number {
  const BLOCKS = 'p, li, td, th, tr, h1, h2, h3, h4, h5, h6, pre, blockquote, dt, dd, div';
  const MATH = '.math, .math-source';
  const doc = root.ownerDocument ?? document;
  const markdowns = [...root.querySelectorAll('.markdown')];
  for (const md of markdowns) {
    if (!md.contains(range.startContainer) || !md.contains(range.endContainer)) continue;
    const nodes: (Text | Element)[] = [];
    const texts: string[] = [];
    const breaks: boolean[] = [];
    let block: Element | null = null;
    const walker = doc.createTreeWalker(md, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const math = n.parentElement?.closest(MATH) ?? null;
      if (math && math === nodes[nodes.length - 1]) continue;
      const node = math ?? (n as Text);
      const own = (math ?? n).parentElement?.closest(BLOCKS) ?? null;
      breaks.push(nodes.length > 0 && own !== block);
      block = own;
      nodes.push(node);
      const tex = math
        ? texText((math.querySelector('annotation') ?? math.querySelector('code') ?? math).textContent ?? '')
        : (n as Text).data;
      texts.push(tex);
    }
    const matches = findAllQuotes(texts, quote, breaks);
    if (matches.length <= 1) return 0;
    for (let i = 0; i < matches.length; i++) {
      const span = matches[i]!;
      const cand = doc.createRange();
      const start = nodes[span.start.part]!;
      const end = nodes[span.end.part]!;
      if (start.nodeType === Node.TEXT_NODE) cand.setStart(start, span.start.offset);
      else cand.setStartBefore(start);
      if (end.nodeType === Node.TEXT_NODE) cand.setEnd(end, span.end.offset);
      else cand.setEndAfter(end);
      // Selection overlaps or matches this occurrence.
      if (range.compareBoundaryPoints(Range.START_TO_END, cand) >= 0 && range.compareBoundaryPoints(Range.END_TO_START, cand) <= 0) {
        return i;
      }
    }
  }
  return 0;
}

/** Helper to check if a kind is `'selection'`. */
export function isSelectionFollowUp(kind: SideFollowUpKind): boolean {
  return kind === 'selection';
}

export type ScrollPaneAxis = 'vertical-only' | 'horizontal' | 'both';
export type OverflowXPolicy = 'hidden' | 'clip' | 'auto' | 'visible';
export type ButtonLabelKind = 'dynamic' | 'fixed-short';
export type WrapPolicy = 'normal' | 'nowrap';
export type RadiusPolicy = 'rounded-box' | 'pill-999';
export type SidePanelKind = 'project-ask' | 'lead-ask' | 'side-follow-up';
export type PointerKind = 'fine' | 'coarse';
export type HeaderControlKind = 'close' | 'new-question' | 'clear' | 'delete';

export interface ButtonStyleSpec {
  wrap: WrapPolicy;
  radius: RadiusPolicy;
}

export interface HeaderLayoutSpec {
  metaFullWidth: boolean;
  visualCompact28: boolean;
  touchReach44: boolean;
  noAdjacentOverlap: boolean;
}

/**
 * CSS Overflow Module promotion rule: setting `overflow-y: auto` while leaving `overflow-x`
 * at `visible` promotes `overflow-x` to `auto`. Mirrors `bend/ui_layout.bend`.
 */
export function effectiveOverflowX(yAuto: boolean, declaredX: OverflowXPolicy): OverflowXPolicy {
  return yAuto && declaredX === 'visible' ? 'auto' : declaredX;
}

/** Required `overflow-x` value for a scroll container axis. Mirrors `bend/ui_layout.bend`. */
export function requiredOverflowX(axis: ScrollPaneAxis): OverflowXPolicy {
  return axis === 'vertical-only' ? 'hidden' : 'auto';
}

/** Whether a scroll container upholds its horizontal-overflow lock. Mirrors `bend/ui_layout.bend`. */
export function scrollPaneHorizontalLocked(axis: ScrollPaneAxis, yAuto: boolean, declaredX: OverflowXPolicy): boolean {
  if (axis !== 'vertical-only') return true;
  const eff = effectiveOverflowX(yAuto, declaredX);
  return eff === 'hidden' || eff === 'clip';
}

/** Canonical wrap and border-radius policy for buttons by label kind. Mirrors `bend/ui_layout.bend`. */
export function buttonStylePolicy(kind: ButtonLabelKind): ButtonStyleSpec {
  return kind === 'dynamic' ? { wrap: 'normal', radius: 'rounded-box' } : { wrap: 'nowrap', radius: 'pill-999' };
}

/** Whether a button's wrap and radius settings uphold design-language §4. Mirrors `bend/ui_layout.bend`. */
export function buttonWrapValid(kind: ButtonLabelKind, wrap: WrapPolicy, radius: RadiusPolicy): boolean {
  if (kind === 'dynamic') return wrap === 'normal' && radius === 'rounded-box';
  return wrap === 'nowrap' || radius === 'rounded-box';
}

/** Unified side-panel header layout & touch-target contract. Mirrors `bend/ui_layout.bend`. */
export function sidePanelHeaderPolicy(_panel: SidePanelKind, pointer: PointerKind, _ctrl: HeaderControlKind): HeaderLayoutSpec {
  return {
    metaFullWidth: true,
    visualCompact28: true,
    touchReach44: pointer === 'coarse',
    noAdjacentOverlap: true,
  };
}

export type ComponentMount = 'eager' | 'lazy';
export type StylesheetLoad = 'eager' | 'lazy';

/** Whether a stylesheet is present in the document given whether any lazy route chunk has been visited. Mirrors `bend/ui_layout.bend`. */
export function stylesheetLoaded(sheet: StylesheetLoad, lazyVisited: boolean): boolean {
  return sheet === 'eager' || lazyVisited;
}

/** Required stylesheet delivery timing for a component's mount timing. Mirrors `bend/ui_layout.bend`. */
export function requiredStylesheetLoad(mount: ComponentMount): StylesheetLoad {
  return mount === 'eager' ? 'eager' : 'lazy';
}

/** Whether placing a component's CSS rules in `sheet` guarantees styling on initial render. Mirrors `bend/ui_layout.bend`. */
export function cssPlacementValid(mount: ComponentMount, sheet: StylesheetLoad): boolean {
  return mount === 'lazy' || sheet === 'eager';
}

/** Whether a component has its CSS loaded before the user has ever clicked a lazy route. Mirrors `bend/ui_layout.bend`. */
export function styledBeforeFirstClick(mount: ComponentMount, sheet: StylesheetLoad): boolean {
  return mount === 'lazy' || stylesheetLoaded(sheet, false);
}

export type SettingsScrollCard = 'handoffs' | 'shares';

export interface ScrollBoxSpec {
  hasMaxHeight: boolean;
  yAuto: boolean;
  declaredX: OverflowXPolicy;
  headerOutsideScroll: boolean;
}

/** Canonical bounded-height scroll box policy for Settings → Advanced list cards. Mirrors `bend/ui_layout.bend`. */
export function settingsCardScrollPolicy(_card: SettingsScrollCard, _compact: boolean): ScrollBoxSpec {
  return {
    hasMaxHeight: true,
    yAuto: true,
    declaredX: 'hidden',
    headerOutsideScroll: true,
  };
}

/** Whether a Settings → Advanced scroll box upholds bounded vertical scrolling with no horizontal overflow. Mirrors `bend/ui_layout.bend`. */
export function settingsScrollBoxValid(spec: ScrollBoxSpec): boolean {
  return (
    spec.hasMaxHeight && spec.yAuto && spec.headerOutsideScroll && scrollPaneHorizontalLocked('vertical-only', spec.yAuto, spec.declaredX)
  );
}

/** Whether a Settings → Advanced card scrolls vertically: only when populated, overflowing, and backed by a valid bounded scroll box. Mirrors `bend/ui_layout.bend`. */
export function settingsCardScrollsWhenOverflow(hasItems: boolean, contentExceedsCap: boolean, spec: ScrollBoxSpec): boolean {
  return hasItems && contentExceedsCap && settingsScrollBoxValid(spec);
}

export type DropdownPickerKind = 'cli' | 'voice-language' | 'memory-scope';
export type ViewportClass = 'narrow-phone' | 'phone' | 'tablet' | 'desktop';
export type PickerControlKind = 'native-select' | 'horizontal-segmented';

export interface PickerSpec {
  control: PickerControlKind;
  horizontalScroll: boolean;
  touchHeight44: boolean;
  preservesPausedGuard: boolean;
}

/** Canonical uniform dropdown-picker policy across every viewport size and pointer kind. Mirrors `bend/ui_layout.bend`. */
export function dropdownPickerPolicy(_picker: DropdownPickerKind, _viewport: ViewportClass, pointer: PointerKind): PickerSpec {
  return {
    control: 'native-select',
    horizontalScroll: false,
    touchHeight44: pointer === 'coarse',
    preservesPausedGuard: true,
  };
}

/** Whether a picker implementation upholds the uniform dropdown, zero-horizontal-scroll, 44px coarse touch, and paused-guard contract. Mirrors `bend/ui_layout.bend`. */
export function dropdownPickerValid(pointer: PointerKind, spec: PickerSpec): boolean {
  if (spec.control !== 'native-select') return false;
  if (spec.horizontalScroll) return false;
  if (pointer === 'coarse' && !spec.touchHeight44) return false;
  return spec.preservesPausedGuard;
}
