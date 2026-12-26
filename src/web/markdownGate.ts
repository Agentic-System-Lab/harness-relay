import type { Root } from 'hast';
import { MARKDOWN_TIME, markdownLimitMs, setMarkdownReadable } from '../shared/mentions';

/*
 * The page does only linear work on its main thread to show a long Markdown text. The parser (micromark, under
 * react-markdown) takes more than linear time on some text: runs of emphasis markers, nested lists or quotes,
 * comments never closed (seconds for kilobytes, hours for a megabyte), and runs out of stack on deep nesting; a
 * browser cannot stop a read on its main thread. So a long text is read in a worker (`markdownCheck.worker.ts`:
 * react-markdown's steps and the chat's plugins, `readMarkdown()`), which sends back the HTML syntax tree (hast) the
 * page then draws (`drawTree()` in `components/Markdown.tsx`: react-markdown's last step, linear). The worker is
 * stopped past its limit: the server's (`markdownLimitMs()`: ten times what dense ordinary Markdown of that length
 * takes, and half a second), with this device's speed, so that the chat and the server take the same texts for
 * Markdown. A text past it, one the parser fails on, and one longer than `MARKDOWN_TIME.maxChars` (never read) are
 * shown as plain text, with a note. Short texts (`DIRECT_CHARS`) are read at once, by react-markdown itself: their
 * worst is short. While a text waits for its tree, its message shows what it showed last (a reply streaming in), or
 * the text as it is.
 */

/** What a text is shown as: read at once (short), plain text, or the tree the worker read; undefined while it waits. */
export type MarkdownShown = 'direct' | 'plain' | Root;

/**
 * Up to this many characters, a text is read at once: at worst about 50 ms on a laptop (nested lists, lists in
 * quotes, nested quotes, measured with the chat's plugins on 2026-12-13), some 250 ms on a phone five times slower.
 */
export const DIRECT_CHARS = 2_000;

/** How many workers in a row may fail to load before the page stops trying. */
const LOAD_TRIES = 3;

/** The most characters of texts whose trees are kept, and the most trees (the least recently shown go first). */
const TREE_CHARS = 1_000_000;
const TREES = 200;

/** The most characters of texts kept as shown plain (the oldest go first). */
const PLAIN_CHARS = 4_000_000;

/** The options a Markdown text is read with (`remarkRelay`'s). */
export interface MarkdownFlags {
  media?: boolean;
  files?: boolean;
  notebook?: boolean;
  breaks?: boolean;
}

/** The options a Markdown text is read with, with the names it highlights (`remarkRelay`'s). */
export interface MarkdownOptions extends MarkdownFlags {
  mentions: readonly string[];
}

/** What the page asks the worker: read `text` with `options`. */
export interface CheckRequest {
  id: number;
  text: string;
  options: MarkdownOptions;
}

/**
 * What the worker says: once loaded, how fast this device reads dense ordinary Markdown (`markdownMsPerChar()`, ms
 * a character); then, of each text, its tree, or that it could not read it.
 */
export type CheckReply = { ready: true; rate: number } | { id: number; tree: Root } | { id: number; failed: true };

/** The few parts of a Worker the gate uses. */
export interface CheckWorker {
  postMessage(message: CheckRequest): void;
  terminate(): void;
  onmessage: ((event: { data: CheckReply }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  /** A message the page could not take (a tree too deep to copy back). */
  onmessageerror: ((event: unknown) => void) | null;
}

export interface GateOptions {
  makeWorker: () => CheckWorker;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  /** How many workers read at once. */
  workers: number;
  /** When true, workers are spawned lazily on the first `check()` instead of at gate creation. */
  lazy?: boolean;
  /** When set (> 0), idle workers are terminated after this many milliseconds with no pending work. */
  idleTerminateMs?: number;
}

export interface MarkdownGate {
  /** What `text`, read with `options`, is shown as, when known (a long one once its worker is done). */
  shown(text: string, options: MarkdownOptions): MarkdownShown | undefined;
  /**
   * Has the worker read `text` (for `owner`, a message on the page): resolves with what it is shown as, or with
   * undefined once `owner` no longer waits for it (`release()`). The newest texts asked for are read first.
   */
  check(text: string, options: MarkdownOptions, owner: string): Promise<MarkdownShown | undefined>;
  /** `owner` no longer waits for the texts it asked for: those nobody else waits for are not read. */
  release(owner: string): void;
  /** A tree no message shows any more (a reply that has grown since): not kept. */
  drop(text: string, options: MarkdownOptions): void;
  /** A text that could not be drawn (out of stack): plain from now on. */
  markPlain(text: string, options: MarkdownOptions): void;
  /** Resolves once no text waits for the worker. */
  settled(): Promise<void>;
}

interface Job {
  key: string;
  text: string;
  options: MarkdownOptions;
  waiters: { owner: string; resolve: (v: MarkdownShown | undefined) => void }[];
}

interface Slot {
  worker: CheckWorker;
  ready: boolean;
  job?: Job;
  id?: number;
  timer?: unknown;
}

/**
 * Compact 128-bit fingerprint of `text` + its length + `options` (4 independent 32-bit mixing lanes),
 * avoiding retaining megabytes of verbatim raw Markdown text as Map keys in `trees` and `plain`.
 */
function hashText128(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  let h3 = 0x85ebca77;
  let h4 = 0xc2b2ae3d;
  const len = text.length;
  for (let i = 0; i < len; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
    h3 = Math.imul((h3 + c) ^ (h3 >>> 13), 0xc2b2ae35);
    h4 = Math.imul(h4 ^ ((c << 7) | (c >>> 9)), 0x27d4eb2f);
  }
  return `${len}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}:${(h3 >>> 0).toString(36)}:${(h4 >>> 0).toString(36)}`;
}

/** The key a text read with `options` is kept under. */
const keyOf = (text: string, options: MarkdownOptions) =>
  `${JSON.stringify([options.mentions, options.media, options.files, options.notebook, options.breaks])}\u0000${hashText128(text)}`;

export function createMarkdownGate(o: GateOptions): MarkdownGate {
  // The trees kept, least recently shown first, and the texts shown plain, oldest first, by `keyOf()`.
  const trees = new Map<string, { tree: Root; chars: number }>();
  let treeChars = 0;
  const plain = new Map<string, number>();
  let plainChars = 0;
  // How fast this device reads dense ordinary Markdown (ms a character), from the first worker that loaded.
  let rate: number | undefined;
  // Workers that failed to load in a row; at `LOAD_TRIES`, none will: nothing long is read, all of it plain.
  let loadFailures = 0;
  let broken = false;
  const queue: Job[] = [];
  const jobs = new Map<string, Job>();
  const slots: Slot[] = [];
  let nextId = 1;
  let settledWaiters: (() => void)[] = [];
  let idleTimer: unknown;

  const clearIdle = () => {
    if (idleTimer !== undefined) {
      o.clearTimer(idleTimer);
      idleTimer = undefined;
    }
  };

  const scheduleIdle = () => {
    clearIdle();
    if (!o.idleTerminateMs || o.idleTerminateMs <= 0 || !slots.length || busy()) return;
    idleTimer = o.setTimer(() => {
      idleTimer = undefined;
      if (busy()) return;
      for (const slot of slots.splice(0)) slot.worker.terminate();
    }, o.idleTerminateMs);
  };

  const forgetTree = (key: string) => {
    const kept = trees.get(key);
    if (!kept) return;
    trees.delete(key);
    treeChars -= kept.chars;
  };

  const keepTree = (key: string, tree: Root, chars: number) => {
    forgetTree(key);
    trees.set(key, { tree, chars });
    treeChars += chars;
    for (const [old] of trees) {
      if ((treeChars <= TREE_CHARS && trees.size <= TREES) || old === key) break;
      forgetTree(old);
    }
  };

  const keepPlain = (key: string, chars: number) => {
    forgetTree(key);
    if (plain.has(key)) return;
    plain.set(key, chars);
    plainChars += chars;
    for (const [old, n] of plain) {
      if (plainChars <= PLAIN_CHARS || old === key) break;
      plain.delete(old);
      plainChars -= n;
    }
  };

  const busy = () => queue.length > 0 || slots.some((s) => s.job);
  const maybeSettled = () => {
    if (busy()) return;
    scheduleIdle();
    const waiting = settledWaiters;
    settledWaiters = [];
    waiting.forEach((w) => w());
  };

  const decide = (job: Job, tree: Root | undefined) => {
    jobs.delete(job.key);
    if (tree) keepTree(job.key, tree, job.text.length);
    else keepPlain(job.key, job.text.length);
    job.waiters.forEach((w) => w.resolve(tree ?? 'plain'));
  };

  const spawn = (): Slot => {
    const slot: Slot = { worker: o.makeWorker(), ready: false };
    slot.worker.onmessage = ({ data }) => {
      if ('ready' in data) {
        slot.ready = true;
        loadFailures = 0;
        rate ??= data.rate;
        pump();
        return;
      }
      if (slot.job && data.id === slot.id) finish(slot, 'tree' in data ? data.tree : undefined);
    };
    slot.worker.onerror = () => {
      if (!slot.ready) {
        slot.worker.terminate();
        slots.splice(slots.indexOf(slot), 1);
        // None loads: the long texts are shown plain rather than read on the page.
        if (++loadFailures >= LOAD_TRIES) {
          broken = true;
          for (const job of queue.splice(0)) decide(job, undefined);
          maybeSettled();
          return;
        }
        pump();
        return;
      }
      // It failed reading: as the parser failing.
      if (slot.job) finish(slot, undefined);
    };
    // Its tree could not reach the page: as the parser failing too.
    slot.worker.onmessageerror = () => {
      if (slot.job) finish(slot, undefined);
    };
    slots.push(slot);
    return slot;
  };

  const finish = (slot: Slot, tree: Root | undefined) => {
    o.clearTimer(slot.timer);
    const job = slot.job!;
    slot.job = undefined;
    slot.id = undefined;
    decide(job, tree);
    pump();
    maybeSettled();
  };

  const start = (slot: Slot, job: Job) => {
    const id = nextId++;
    slot.job = job;
    slot.id = id;
    slot.worker.postMessage({ id, text: job.text, options: job.options });
    slot.timer = o.setTimer(
      () => {
        // Past its limit: stopped where it is; `pump()` below spawns a replacement when eager or when work remains.
        slot.worker.terminate();
        slots.splice(slots.indexOf(slot), 1);
        const late = slot.job!;
        slot.job = undefined;
        slot.id = undefined;
        decide(late, undefined);
        pump();
        maybeSettled();
      },
      markdownLimitMs(job.text.length, rate!),
    );
  };

  const pump = () => {
    if (broken) return;
    if (busy()) clearIdle();
    const activeCount = slots.reduce((n, s) => n + (s.job ? 1 : 0), 0);
    const targetSlots = o.lazy ? Math.min(o.workers, activeCount + queue.length) : o.workers;
    while (slots.length < targetSlots) spawn();
    for (const slot of slots) {
      if (!slot.ready || slot.job) continue;
      const job = queue.pop();
      if (!job) break;
      start(slot, job);
    }
    if (!busy()) scheduleIdle();
  };

  // Eager mode starts workers immediately (used in unit tests); lazy mode spawns on first long text.
  if (!o.lazy) pump();

  const shown = (text: string, options: MarkdownOptions, key?: string): MarkdownShown | undefined => {
    // One that could not be drawn (`markPlain()`), however short, stays plain.
    if (plain.size && plain.has((key ??= keyOf(text, options)))) return 'plain';
    if (text.length <= DIRECT_CHARS) return 'direct';
    if (text.length > MARKDOWN_TIME.maxChars || broken) return 'plain';
    const kept = trees.get((key ??= keyOf(text, options)));
    if (!kept) return undefined;
    // Shown again: the last to go.
    trees.delete(key);
    trees.set(key, kept);
    return kept.tree;
  };

  return {
    shown: (text, options) => shown(text, options),
    check(text, options, owner) {
      const key = keyOf(text, options);
      const known = shown(text, options, key);
      if (known) return Promise.resolve(known);
      let job = jobs.get(key);
      if (!job) {
        job = { key, text, options, waiters: [] };
        jobs.set(key, job);
        queue.push(job);
      }
      const asked = job;
      const result = new Promise<MarkdownShown | undefined>((resolve) => asked.waiters.push({ owner, resolve }));
      pump();
      return result;
    },
    release(owner) {
      for (let i = queue.length - 1; i >= 0; i--) {
        const job = queue[i]!;
        const mine = job.waiters.filter((w) => w.owner === owner);
        if (!mine.length) continue;
        job.waiters = job.waiters.filter((w) => w.owner !== owner);
        mine.forEach((w) => w.resolve(undefined));
        if (!job.waiters.length) {
          queue.splice(i, 1);
          jobs.delete(job.key);
        }
      }
      maybeSettled();
    },
    drop: (text, options) => forgetTree(keyOf(text, options)),
    markPlain: (text, options) => keepPlain(keyOf(text, options), text.length),
    settled() {
      if (!busy()) return Promise.resolve();
      return new Promise((resolve) => settledWaiters.push(resolve));
    },
  };
}

/** What a message shows of its text: read at once, the tree a worker read, plain, or the text as it is while it waits. */
export type Shown = { as: 'direct'; text: string } | { as: 'tree'; text: string; tree: Root } | { as: 'plain' } | { as: 'waiting' };

interface Kept {
  text: string;
  options: MarkdownOptions;
  shown: 'direct' | Root;
  /** The number of the check it came from: only a later one replaces it. */
  check: number;
}

/**
 * What one message shows as its text changes (a reply streaming in): what the gate knows of its text, else what it
 * showed last (the text before, as read), else the text as it is. A worker's answer for any of its texts is shown
 * once it is the newest asked for, whatever the order the answers come in; an older one never replaces a newer.
 */
export class ShownText {
  private last: Kept | undefined;
  private checks = 0;

  constructor(private readonly gate: MarkdownGate) {}

  /** What to show of `text` now, `known` being what the gate knows of it (`shown()`). */
  show(text: string, options: MarkdownOptions, known: MarkdownShown | undefined): Shown {
    if (known === 'plain') return { as: 'plain' };
    if (known) {
      // Numbered as a new check: an answer for a text asked for before it never replaces it.
      if (this.last?.shown !== known || this.last.text !== text) this.keep({ text, options, shown: known, check: ++this.checks });
      return known === 'direct' ? { as: 'direct', text } : { as: 'tree', text, tree: known };
    }
    const last = this.last;
    if (!last) return { as: 'waiting' };
    return last.shown === 'direct' ? { as: 'direct', text: last.text } : { as: 'tree', text: last.text, tree: last.shown };
  }

  /** Has the gate read `text` for `owner`: `redraw()` once its answer changes what `show()` gives. */
  check(text: string, options: MarkdownOptions, owner: string, redraw: () => void): void {
    const check = ++this.checks;
    void this.gate.check(text, options, owner).then((v) => {
      if (!v || check < (this.last?.check ?? 0)) return;
      if (v !== 'plain') this.keep({ text, options, shown: v, check });
      // A text before the newest (a reply streaming in) shows while the newest waits; plain only once it is the newest.
      if (v !== 'plain' || check === this.checks) redraw();
    });
  }

  private keep(next: Kept) {
    const before = this.last;
    // A tree no longer shown here (the reply has grown since) is not kept for long; the same text's, read again, is.
    if (
      before &&
      typeof before.shown === 'object' &&
      before.shown !== next.shown &&
      keyOf(before.text, before.options) !== keyOf(next.text, next.options)
    ) {
      this.gate.drop(before.text, before.options);
    }
    this.last = next;
  }
}

let shared: MarkdownGate | null | undefined;

/**
 * The page's gate, its workers started at once; null where there are no workers (the tests, which render on Node):
 * every text is read on the spot there. It also has the @mention rule (`src/shared/mentions.ts`) read a long text as
 * plain text in the browser: no worker reads it for that, and the page reads no long text itself.
 */
export function markdownGate(): MarkdownGate | null {
  if (shared !== undefined) return shared;
  if (typeof Worker === 'undefined') return (shared = null);
  const gate = createMarkdownGate({
    makeWorker: () => new Worker(new URL('./markdownCheck.worker.ts', import.meta.url), { type: 'module' }) as unknown as CheckWorker,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    workers: Math.max(1, Math.min(2, (navigator.hardwareConcurrency || 2) - 1)),
    lazy: true,
    idleTerminateMs: 60_000,
  });
  setMarkdownReadable((text) => text.length <= DIRECT_CHARS);
  return (shared = gate);
}

/** Resolves once every text on the page is drawn as it will be (a shared page copies what is shown). */
export async function markdownSettled(): Promise<void> {
  const gate = markdownGate();
  if (!gate) return;
  await gate.settled();
  // React draws what came back in a later frame.
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}
