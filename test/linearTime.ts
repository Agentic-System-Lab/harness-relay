import vm from 'node:vm';
import { expect } from 'vitest';
import { BLOCKS, OPENINGS, hostileText, hostileTexts } from './hostileText';
import { slow, stuck } from './timeouts';

/*
 * How `test/linear-text.test.ts` and `test/linear-commands.test.ts` try a reader of text an agent wrote: on every hostile
 * text (`hostileText.ts`), within many times what reading as much ordinary text takes. A script's time limit stops a
 * reader there, so one made superlinear fails in its limit instead of holding the test for minutes.
 */

export type Reader = (text: string) => unknown;

/** A reply as agents write them: headings, lists, links, code, a table, mentions, steps. */
export const ORDINARY = `## Plan for @Bob

1. Read [the guide](https://example.com/guide) and \`src/app.ts\`.
2. **Fix** the _parser_ in ~~two~~ one place (see https://github.com/a/b/pull/1).

| File | Change |
| --- | --- |
| a.ts | one line |

\`\`\`ts
const x = [1, 2, 3].map((n) => n * 2);
\`\`\`

> Quoted: it works (mostly).
<steps>
1. Open the settings.
2. Turn it on.
</steps>
`;

/** Command lines as agents run them: chains, pipes, substitutions, a heredoc, a quoted script. */
export const ORDINARY_COMMANDS = `git status && npm test -- --run src/app.ts 2>&1 | tail -n 20
cat > notes.md <<'EOF'
Done: $(date) in \`pwd\`
EOF
sh -c 'for f in src/*.ts; do echo "$f"; done' ; x=\${HOME:-/tmp}; ls "$x"
`;

export const ordinary = (size: number, text = ORDINARY) => text.repeat(Math.ceil(size / text.length));

const context = vm.createContext({});
const call = new vm.Script('run()');

/**
 * Whether `read(text)` finishes within `ms`. A slow regular expression is stopped there (a script's time limit stops
 * one), so a reader made superlinear fails this test in its limit instead of holding it for minutes.
 */
export function within(ms: number, read: Reader, text: string): boolean {
  context.run = () => {
    try {
      read(text);
    } catch {
      // Refusing a text is reading it.
    }
  };
  try {
    call.runInContext(context, { timeout: Math.ceil(ms) });
    return true;
  } catch (e) {
    if ((e as { code?: string }).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') return false;
    throw e;
  } finally {
    context.run = undefined;
  }
}

/** The fastest of `times` readings of `text`, in milliseconds (the first also warms the reader up). */
export function fastest(read: Reader, text: string, times = 3): number {
  let best = Infinity;
  for (let i = 0; i < times; i++) {
    const started = performance.now();
    try {
      read(text);
    } catch {
      // As above.
    }
    best = Math.min(best, performance.now() - started);
  }
  return best;
}

/** The size of the texts of many lines and blocks: where each line or block makes a reader read all the rest again. */
export const LONG = 256_000;
export const HUGE = 1_000_000;
/** The openings of every block after a text, so that every reader reads it (one of steps reads no reply without `<steps`). */
export const AFTER = `\n${OPENINGS.join('\n')}`;
const BEFORE = `${BLOCKS.map(([open]) => open).join('\n')}\n`;
const CLOSING = `\n${BLOCKS.map(([, close]) => close)
  .reverse()
  .join('\n')}`;
export const HOSTILE = 'a megabyte of hostile texts';

/**
 * How a kind of text is read. A reply's reader: each hostile text alone (a name, a line), after a word and before every
 * opening (as prose), inside every block at once; two marks in turn only after a word, which is where emphasis reads
 * them. A command line's: each alone, 8,000 characters long, as its readers do far more for each character (the
 * expressions inside them are each timed on a megabyte where they were made linear, by hand, against their old ones).
 */
interface Kind {
  size: number;
  ordinary: string;
  placed: (what: string, text: string) => [string, string][];
  /** The texts of many lines or many blocks, each a line or a block a reader may read all the rest after. */
  many: readonly string[];
  /** How a long text is read: a run after an opening as it is (the openings after it would close it). */
  long: (what: string, text: string) => string;
  huge: () => Record<string, string>;
}

export const KINDS = {
  reply: {
    size: 16_000,
    ordinary: ORDINARY,
    placed: (what, text) => {
      const afterWord: [string, string] = [`${what} after a word`, `a${text}${AFTER}`];
      if (what.startsWith('pair ')) return [afterWord];
      return [[what, text], afterWord, [`${what} in blocks`, BEFORE + text + CLOSING]];
    },
    many: [
      'run "\\n"',
      'run "`"',
      'unit "```\\n"',
      'unit "~~~\\n"',
      'unit "$$\\n"',
      'unit "  \\n"',
      'unit "> - "',
      'unit "<steps>\\n1. "',
      'unit "<ui>\\n"',
      'unit "[ASK_USER]"',
      'unit "<task-message to=\\"a\\">"',
      'unit "<secret name=\\"a\\">"',
      'unit "<command run=\\"a\\">"',
      'unit "<remember"',
      'unit "<!--"',
      'unit "</"',
      'unit "<title"',
      'unit "<shellId: "',
      '" " after "```"',
    ],
    long: (what, text) => (what.includes(' after ') ? text : text + AFTER),
    huge: () => ({
      [HOSTILE]: hostileText(HUGE) + AFTER,
      'a megabyte of hostile texts in blocks': hostileText(HUGE, { inBlocks: true }),
      'a megabyte of ordinary replies': ordinary(HUGE),
    }),
  },
  line: {
    size: 8_000,
    ordinary: ORDINARY_COMMANDS,
    placed: (what, text) => [[what, text]],
    many: ['run "\\n"', 'run "`"', 'unit "<<a\\n"', 'unit "cat <<a\\nb\\na\\n"', 'unit "xargs "', 'unit "env "', 'unit "$(("'],
    long: (_what, text) => text,
    huge: () => ({ [HOSTILE]: hostileText(HUGE) }),
  },
} satisfies Record<string, Kind>;

const made = new Map<string, unknown>();
const once = <T>(key: string, make: () => T): T => {
  if (!made.has(key)) made.set(key, make());
  return made.get(key) as T;
};

/** The hostile texts a kind's readers read, in their places. */
export const textsOf = (kind: Kind) =>
  once(`texts ${kind.size}`, () => [...hostileTexts(kind.size)].flatMap(([what, text]) => kind.placed(what, text)));
/** Its long texts, by name. */
export const longOf = (kind: Kind) =>
  once(`long ${kind.size}`, () =>
    [...hostileTexts(LONG)].filter(([what]) => kind.many.includes(what)).map(([what, text]) => [what, kind.long(what, text)] as const),
  );

/**
 * Whether `read` reads `text` within `limit`. A machine that paused can hold one reading past it, or two: then the
 * text four times as long tells, read within eight times the limit in linear time, and not in sixteen in quadratic
 * time.
 */
function readsInTime(kind: Kind, read: Reader, what: string, text: string, limit: number): boolean {
  if (within(limit, read, text) || within(limit, read, text)) return true;
  const longer = once(`longer ${kind.size}`, () => hostileTexts(4 * kind.size));
  const name = what.replace(/ (?:after a word|in blocks)$/, '');
  const [, long] = kind.placed(name, longer.get(name)!).find(([w]) => w === what)!;
  // A text heavier for each character than ordinary text (a run of backticks), or a busy machine: held to itself, read
  // four times as long within eight times what it took (twice what linear time takes, half what quadratic time does).
  const own = Math.max(limit, 8 * fastest(read, text, 2)) + stuck(40);
  return within(own, read, long) || within(own, read, long);
}

/** That `read` reads every hostile text of its kind, its long texts and a megabyte of them in linear time. */
export function readsLinearly(name: string, read: Reader, kind: Kind): void {
  // Its limit: what reading as much ordinary text takes, many times over, and room for a busy machine.
  const perText = fastest(read, ordinary(kind.size, kind.ordinary));
  const limit = slow(40) + 20 * perText;
  for (const [what, text] of textsOf(kind)) expect(readsInTime(kind, read, what, text, limit), `${name}: ${what}`).toBe(true);
  // Longer texts, and a megabyte of them all and of ordinary replies, within what reading as much takes in
  // proportion: the square of a few thousand lines, or of a few thousand characters for each, takes seconds. A long
  // text is held to the same text at its kind's size, in proportion (four times what linear time takes, a quarter of
  // what quadratic time does), so that a text heavier than ordinary text for each character (a run of backticks) is
  // not taken for one read in more than linear time; with room for a busy machine (`stuck()`: a CI runner's bursts).
  const longLimit = slow(200) + 20 * (LONG / kind.size) * perText;
  const short = once(`short ${kind.size}`, () => hostileTexts(kind.size));
  for (const [what, text] of longOf(kind)) {
    const own = 4 * (LONG / kind.size) * fastest(read, kind.long(what, short.get(what)!), 2);
    const ms = Math.max(longLimit, stuck(200) + own);
    expect(within(ms, read, text) || within(ms, read, text), `${name}: ${what}, longer`).toBe(true);
  }
  const hugeLimit = slow(500) + 20 * (HUGE / kind.size) * perText;
  for (const [what, text] of Object.entries(once(`huge ${kind.size}`, kind.huge)))
    expect(within(hugeLimit, read, text) || within(hugeLimit, read, text), `${name}: ${what}`).toBe(true);
}
