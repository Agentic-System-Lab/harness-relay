import type { Root } from 'hast';
import { afterEach, describe, expect, it } from 'vitest';
import { MARKDOWN_TIME, markdownLimitMs, mentionsInMarkdown, setMarkdownReadable } from '../src/shared/mentions';
import {
  DIRECT_CHARS,
  createMarkdownGate,
  type CheckReply,
  type CheckRequest,
  type CheckWorker,
  type MarkdownOptions,
} from '../src/web/markdownGate';
import { forTransfer, readMarkdown } from '../src/web/markdownPlugins';

/** A worker the test answers for: what it was asked, and whether it was stopped. */
class FakeWorker implements CheckWorker {
  posted: CheckRequest[] = [];
  terminated = false;
  onmessage: ((event: { data: CheckReply }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onmessageerror: ((event: unknown) => void) | null = null;
  postMessage(message: CheckRequest) {
    this.posted.push(message);
  }
  terminate() {
    this.terminated = true;
  }
  ready(rate = 0.001) {
    this.onmessage?.({ data: { ready: true, rate } });
  }
  /** The tree of the text it was last asked for (a root holding the text), or that it could not read it. */
  answer(read: boolean, id = this.posted.at(-1)!.id) {
    const text = this.posted.find((p) => p.id === id)?.text ?? '';
    this.onmessage?.({ data: read ? { id, tree: treeOf(text) } : { id, failed: true } });
  }
}

const treeOf = (text: string): Root => ({ type: 'root', children: [{ type: 'text', value: text }] });

/** A gate with fake workers and timers: `fire()` fires the timers set by then. */
function setup(workers = 1) {
  const made: FakeWorker[] = [];
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let next = 1;
  const gate = createMarkdownGate({
    makeWorker: () => {
      const w = new FakeWorker();
      made.push(w);
      return w;
    },
    setTimer: (fn, ms) => {
      timers.set(next, { fn, ms });
      return next++;
    },
    clearTimer: (h) => void timers.delete(h as number),
    workers,
  });
  const fire = () => {
    const due = [...timers.entries()];
    timers.clear();
    for (const [, t] of due) t.fn();
  };
  return { gate, made, timers, fire };
}

const plainOptions: MarkdownOptions = { mentions: [] };
const long = (tag: string) => `${tag} ${'word '.repeat(DIRECT_CHARS / 4)}`;
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('the Markdown gate', () => {
  it('has a short text read at once, and starts its workers before any long one', () => {
    const { gate, made } = setup(2);
    expect(made).toHaveLength(2);
    expect(gate.shown('a **short** text', plainOptions)).toBe('direct');
    expect(gate.shown('x'.repeat(DIRECT_CHARS), plainOptions)).toBe('direct');
    expect(gate.shown('x'.repeat(DIRECT_CHARS + 1), plainOptions)).toBeUndefined();
  });

  it('has a long text read once its worker is ready, keeps the tree, and asks again for none', async () => {
    const { gate, made } = setup();
    const text = long('a');
    const options: MarkdownOptions = { mentions: ['Ann'], breaks: true };
    const shown = gate.check(text, options, 'k1');
    expect(made[0]!.posted).toHaveLength(0);
    made[0]!.ready();
    expect(made[0]!.posted).toEqual([{ id: 1, text, options }]);
    made[0]!.answer(true);
    await expect(shown).resolves.toEqual(treeOf(text));
    expect(gate.shown(text, { mentions: ['Ann'], breaks: true })).toEqual(treeOf(text));
    await expect(gate.check(text, { mentions: ['Ann'], breaks: true }, 'k2')).resolves.toEqual(treeOf(text));
    expect(made[0]!.posted).toHaveLength(1);
  });

  it('keeps a tree for the options it was read with only', async () => {
    const { gate, made } = setup();
    made[0]!.ready();
    const text = long('a');
    const shown = gate.check(text, { mentions: ['Ann'] }, 'k');
    made[0]!.answer(true);
    await shown;
    expect(gate.shown(text, { mentions: ['Ann'] })).toBeDefined();
    expect(gate.shown(text, { mentions: ['Bob'] })).toBeUndefined();
    expect(gate.shown(text, { mentions: ['Ann'], files: true })).toBeUndefined();
  });

  it('stops a worker past its limit, shows the text plain and replaces the worker', async () => {
    const { gate, made, timers, fire } = setup();
    made[0]!.ready(0.004);
    const text = long('slow');
    const shown = gate.check(text, plainOptions, 'k');
    // The server's limit, with the speed this device's worker measured.
    expect([...timers.values()][0]!.ms).toBe(markdownLimitMs(text.length, 0.004));
    expect(markdownLimitMs(text.length, 0.004)).toBe(MARKDOWN_TIME.baseMs + MARKDOWN_TIME.times * 0.004 * text.length);
    fire();
    await expect(shown).resolves.toBe('plain');
    expect(made[0]!.terminated).toBe(true);
    expect(made).toHaveLength(2);
    // The next text goes to the new worker, once it is ready.
    const next = gate.check(long('next'), plainOptions, 'k');
    made[1]!.ready();
    made[1]!.answer(true);
    await expect(next).resolves.toEqual(treeOf(long('next')));
  });

  it('shows a text the parser fails on plain', async () => {
    const { gate, made } = setup();
    made[0]!.ready();
    const text = long('deep');
    const shown = gate.check(text, plainOptions, 'k');
    made[0]!.answer(false);
    await expect(shown).resolves.toBe('plain');
    expect(gate.shown(text, plainOptions)).toBe('plain');
    expect(made[0]!.terminated).toBe(false);
  });

  it('ignores a late answer to a text it already gave up on', async () => {
    const { gate, made, fire } = setup();
    made[0]!.ready();
    const shown = gate.check(long('late'), plainOptions, 'k');
    const id = made[0]!.posted[0]!.id;
    fire();
    await expect(shown).resolves.toBe('plain');
    made[0]!.answer(true, id);
    expect(gate.shown(long('late'), plainOptions)).toBe('plain');
  });

  it('has the newest text read first, and none that nobody waits for', async () => {
    const { gate, made } = setup();
    const a = gate.check(long('a'), plainOptions, 'ka');
    const b = gate.check(long('b'), plainOptions, 'kb');
    const c = gate.check(long('c'), plainOptions, 'kc');
    gate.release('kb');
    await expect(b).resolves.toBeUndefined();
    made[0]!.ready();
    expect(made[0]!.posted.map((p) => p.text)).toEqual([long('c')]);
    made[0]!.answer(true);
    await expect(c).resolves.toEqual(treeOf(long('c')));
    expect(made[0]!.posted.map((p) => p.text)).toEqual([long('c'), long('a')]);
    made[0]!.answer(true);
    await expect(a).resolves.toEqual(treeOf(long('a')));
  });

  it('has a text two messages wait for read once, and still for one when the other no longer waits', async () => {
    const { gate, made } = setup();
    const one = gate.check(long('same'), plainOptions, 'k1');
    const two = gate.check(long('same'), plainOptions, 'k2');
    gate.release('k1');
    await expect(one).resolves.toBeUndefined();
    made[0]!.ready();
    expect(made[0]!.posted).toHaveLength(1);
    made[0]!.answer(true);
    await expect(two).resolves.toEqual(treeOf(long('same')));
  });

  it('finishes a read already started for a message that no longer waits, and keeps its tree', async () => {
    const { gate, made } = setup();
    made[0]!.ready();
    const first = gate.check(long('a'), plainOptions, 'k');
    gate.release('k');
    made[0]!.answer(true);
    // A reply streaming in shows the tree of its text before while its newest text is read.
    await expect(first).resolves.toEqual(treeOf(long('a')));
    expect(gate.shown(long('a'), plainOptions)).toEqual(treeOf(long('a')));
  });

  it('keeps a bounded number of trees, the least recently shown going first, and none dropped', async () => {
    const { gate, made } = setup();
    made[0]!.ready();
    const read = async (text: string) => {
      const shown = gate.check(text, plainOptions, 'k');
      made[0]!.answer(true);
      await shown;
    };
    // 1,000,000 characters of trees at most: 400 texts of 2,500 characters fill it.
    const texts = Array.from({ length: 401 }, (_, i) => `${String(i).padStart(4, '0')}${'x'.repeat(2_496)}`);
    for (const text of texts.slice(0, 200)) await read(text);
    expect(gate.shown(texts[0]!, plainOptions)).toBeDefined();
    // 200 trees at most: the next goes past it, and the least recently shown (the second, as the first was just
    // shown) goes.
    await read(texts[200]!);
    expect(gate.shown(texts[1]!, plainOptions)).toBeUndefined();
    expect(gate.shown(texts[0]!, plainOptions)).toBeDefined();
    expect(gate.shown(texts[200]!, plainOptions)).toBeDefined();
    gate.drop(texts[200]!, plainOptions);
    expect(gate.shown(texts[200]!, plainOptions)).toBeUndefined();
  });

  it('keeps no more trees than a million characters of text', async () => {
    const { gate, made } = setup();
    made[0]!.ready();
    // Each within what is read (`MARKDOWN_TIME.maxChars`): five go past a million.
    const big = (i: number) => `${i} ${'y'.repeat(239_000)}`;
    for (let i = 0; i < 5; i++) {
      const shown = gate.check(big(i), plainOptions, 'k');
      made[0]!.answer(true);
      await shown;
    }
    expect(gate.shown(big(0), plainOptions)).toBeUndefined();
    for (let i = 1; i < 5; i++) expect(gate.shown(big(i), plainOptions)).toBeDefined();
  });

  it('settles once no text waits for its worker', async () => {
    const { gate, made } = setup();
    await expect(gate.settled()).resolves.toBeUndefined();
    let settled = false;
    void gate.check(long('a'), plainOptions, 'k');
    void gate.settled().then(() => (settled = true));
    made[0]!.ready();
    await flush();
    expect(settled).toBe(false);
    made[0]!.answer(true);
    await flush();
    expect(settled).toBe(true);
  });

  it('tries another worker when one fails to load, and shows long texts plain once none loads', async () => {
    const { gate, made } = setup();
    const text = long('a');
    const shown = gate.check(text, plainOptions, 'k');
    made[0]!.onerror?.(new Event('error'));
    expect(made).toHaveLength(2);
    made[1]!.onerror?.(new Event('error'));
    made[2]!.onerror?.(new Event('error'));
    await expect(shown).resolves.toBe('plain');
    expect(made).toHaveLength(3);
    expect(gate.shown(long('b'), plainOptions)).toBe('plain');
    await expect(gate.settled()).resolves.toBeUndefined();
  });

  it('counts a worker failing while it reads, or a tree that cannot reach the page, as the parser failing', async () => {
    const { gate, made } = setup();
    made[0]!.ready();
    const failed = gate.check(long('a'), plainOptions, 'k');
    made[0]!.onerror?.(new Event('error'));
    await expect(failed).resolves.toBe('plain');
    const lost = gate.check(long('b'), plainOptions, 'k');
    made[0]!.onmessageerror?.(new Event('messageerror'));
    await expect(lost).resolves.toBe('plain');
  });

  it('shows a text longer than the server reads plain at once, never read', async () => {
    const { gate, made } = setup();
    made[0]!.ready();
    const huge = 'a'.repeat(MARKDOWN_TIME.maxChars + 1);
    expect(gate.shown(huge, plainOptions)).toBe('plain');
    await expect(gate.check(huge, plainOptions, 'k')).resolves.toBe('plain');
    expect(made[0]!.posted).toHaveLength(0);
    expect(gate.shown('a'.repeat(MARKDOWN_TIME.maxChars), plainOptions)).toBeUndefined();
  });

  it('marks a text plain that could not be drawn, and keeps its tree no longer', async () => {
    const { gate, made } = setup();
    made[0]!.ready();
    const shown = gate.check(long('a'), plainOptions, 'k');
    made[0]!.answer(true);
    await shown;
    gate.markPlain(long('a'), plainOptions);
    expect(gate.shown(long('a'), plainOptions)).toBe('plain');
    // However short, and for the options it failed with only.
    gate.markPlain('> deep', plainOptions);
    expect(gate.shown('> deep', plainOptions)).toBe('plain');
    expect(gate.shown('> deep', { mentions: ['Ann'] })).toBe('direct');
  });
});

describe('the read the worker runs', () => {
  it('reads ordinary Markdown into a tree it can send, and throws where the parser runs out of stack', () => {
    const ordinary =
      '## Findings\n\n- a **point** with `code` and a [link](https://example.com), @Ann\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n```ts\nconst a = 1;\n```\n\n';
    const tree = forTransfer(readMarkdown(ordinary.repeat(100), { mentions: ['Ann'], breaks: true, media: true, files: true }));
    // Sent as the worker sends it: a structured clone, without the places in the text.
    const sent = structuredClone(tree);
    expect(sent).toEqual(tree);
    expect(JSON.stringify(sent)).not.toContain('"position"');
    expect(JSON.stringify(sent)).toContain('"mention"');
    expect(() => readMarkdown(`${'>'.repeat(5_000)} x`, plainOptions)).toThrow(RangeError);
  });

  it('takes the names to highlight from the options it is given', () => {
    const text = 'Ask @Ann and @Bob.';
    const names = (mentions: string[]) => JSON.stringify(readMarkdown(text, { mentions })).match(/"mention"/g)?.length ?? 0;
    expect(names(['Ann'])).toBe(1);
    expect(names(['Ann', 'Bob'])).toBe(2);
    expect(names([])).toBe(0);
  });
});

describe('the @mention rule in the browser', () => {
  afterEach(() => setMarkdownReadable(undefined));

  it('reads a text the page may not read as Markdown as plain text', () => {
    const text = 'Ask @Bob, not `@Ann`.';
    expect(mentionsInMarkdown(text, ['Ann', 'Bob'])).toEqual(['Bob']);
    setMarkdownReadable(() => false);
    expect(mentionsInMarkdown(text, ['Ann', 'Bob']).sort()).toEqual(['Ann', 'Bob']);
    setMarkdownReadable((t) => t === text);
    expect(mentionsInMarkdown(text, ['Ann', 'Bob'])).toEqual(['Bob']);
  });
});
