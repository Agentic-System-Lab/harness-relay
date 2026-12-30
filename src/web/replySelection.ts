import { isValidSideFollowUpQuote } from '../shared/sideFollowUp';
import { selectionOccurrenceInReply, selectionPopoverPosition } from './sideFollowUp';

export interface ReplySelectionPrompt {
  quote: string;
  quoteOccurrence: number;
  top: number;
  left: number;
}

export interface ReplySelectionSubscriber {
  getEl: () => HTMLElement | null;
  onSelection: (prompt: ReplySelectionPrompt | null) => void;
}

export interface SelectionEventHost {
  doc: Pick<Document, 'addEventListener' | 'removeEventListener'>;
  win: Pick<Window, 'addEventListener' | 'removeEventListener' | 'getSelection' | 'innerWidth' | 'innerHeight'>;
}

/**
 * Shared delegated selection listener hub for finished agent replies.
 * Replaces 6 global `document`/`window` listeners per mounted message (600+ in long chats)
 * with a single set of 6 listeners shared across all subscribers, attached only while at least
 * one subscriber is mounted and removed immediately when the last unsubscribes.
 */
export function createReplySelectionHub(host: SelectionEventHost) {
  const subscribers = new Set<ReplySelectionSubscriber>();
  let active: ReplySelectionSubscriber | null = null;
  let attached = false;

  const clearActive = () => {
    if (!active) return;
    const prev = active;
    active = null;
    prev.onSelection(null);
  };

  const updateSelection = () => {
    const sel = host.win.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      clearActive();
      return;
    }
    const range = sel.getRangeAt(0);
    const startEl = range.startContainer.nodeType === 1 ? (range.startContainer as Element) : range.startContainer.parentElement;
    const endEl = range.endContainer.nodeType === 1 ? (range.endContainer as Element) : range.endContainer.parentElement;
    const startMd = startEl?.closest('.markdown');
    const endMd = endEl?.closest('.markdown');
    if (!startMd || startMd !== endMd) {
      clearActive();
      return;
    }
    let owner: ReplySelectionSubscriber | undefined;
    let ownerEl: HTMLElement | null = null;
    for (const sub of subscribers) {
      const el = sub.getEl();
      if (el && el.contains(startMd)) {
        owner = sub;
        ownerEl = el;
        break;
      }
    }
    if (!owner || !ownerEl) {
      clearActive();
      return;
    }
    const quote = sel.toString().trim();
    if (!isValidSideFollowUpQuote(quote)) {
      clearActive();
      return;
    }
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      clearActive();
      return;
    }
    const pos = selectionPopoverPosition(
      { top: rect.top, bottom: rect.bottom, left: rect.left, width: rect.width },
      { width: host.win.innerWidth, height: host.win.innerHeight },
      { width: 250, height: 42 },
    );
    const quoteOccurrence = selectionOccurrenceInReply(ownerEl, range, quote);
    if (active && active !== owner) active.onSelection(null);
    active = owner;
    owner.onSelection({ quote, quoteOccurrence, top: pos.top, left: pos.left });
  };

  const onKey = (e: Event) => {
    if ((e as KeyboardEvent).key === 'Escape') clearActive();
    else updateSelection();
  };

  const attach = () => {
    if (attached) return;
    attached = true;
    host.doc.addEventListener('selectionchange', updateSelection);
    host.doc.addEventListener('mouseup', updateSelection);
    host.doc.addEventListener('touchend', updateSelection);
    host.doc.addEventListener('keyup', onKey);
    host.win.addEventListener('scroll', clearActive, true);
    host.win.addEventListener('resize', clearActive);
  };

  const detach = () => {
    if (!attached) return;
    attached = false;
    host.doc.removeEventListener('selectionchange', updateSelection);
    host.doc.removeEventListener('mouseup', updateSelection);
    host.doc.removeEventListener('touchend', updateSelection);
    host.doc.removeEventListener('keyup', onKey);
    host.win.removeEventListener('scroll', clearActive, true);
    host.win.removeEventListener('resize', clearActive);
  };

  return {
    subscribe(sub: ReplySelectionSubscriber): () => void {
      subscribers.add(sub);
      if (subscribers.size === 1) attach();
      return () => {
        subscribers.delete(sub);
        if (active === sub) active = null;
        if (subscribers.size === 0) detach();
      };
    },
    size: () => subscribers.size,
    isAttached: () => attached,
  };
}

let sharedHub: ReturnType<typeof createReplySelectionHub> | undefined;

export function subscribeReplySelection(sub: ReplySelectionSubscriber): () => void {
  sharedHub ??= createReplySelectionHub({ doc: document, win: window });
  return sharedHub.subscribe(sub);
}
