/**
 * Text an agent could write to make a parser of its replies take more than linear time: runs of every ASCII mark, of
 * the openings of what Harness Relay reads in a reply (`[ASK_USER]`, `<steps>`, `<task-message>`, `<secret>`, links,
 * URLs, fences…), two marks in turn, long runs without a space, deep nesting. A regular expression that tries again
 * from every position of such a run, or backtracks over it, takes the square of its length; one that reads it once
 * takes its length. Used by `test/linear-text.test.ts`, and by any test of a parser of what an agent writes.
 */

/** ASCII marks, the space and the tab, and the line break: each a run of its own. */
const MARKS = [
  ...Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).filter((c) => !/[A-Za-z0-9]/.test(c)),
  '\t',
  '\n',
  '\r',
  '\r\n',
];

/** Marks Markdown and Harness Relay's own blocks read: each pair of them, in turn. */
const PAIRED = ['*', '_', '`', '~', '[', ']', '(', ')', '<', '>', '\\', '"', ' ', '\n'];

/** Openings that each start something a reader looks for the end of, and words that runs are made of. */
const UNITS = [
  'a',
  'a ',
  ' a',
  'a.',
  '. ',
  '中',
  '😀',
  '[a](',
  '](',
  '![',
  '[ ',
  '( ',
  '* ',
  '- ',
  '> ',
  '> - ',
  '1. ',
  '# ',
  '  \n',
  '**_',
  '~~_',
  '`a',
  '<a',
  '<a>',
  '</',
  '<!--',
  '```\n',
  '~~~\n',
  '$a',
  '$$\n',
  '\\[',
  '\\n',
  '&a',
  '@a',
  'a@b',
  'a=',
  '%2',
  '{"a":',
  '[{',
  '\u001b[',
  'http://',
  'https://a',
  'www.',
  '[ASK_USER',
  '[ASK_USER]',
  '<steps>',
  '<steps>\n1. ',
  '<task-',
  '<task-message to="a">',
  '<task-card',
  '<remember',
  '<forget ',
  '<secret ',
  '<secret name="a">',
  '<command ',
  '<command run="a">',
  '<ui',
  '<ui>\n',
  '<widget',
  '<progress',
  '<schedule',
  '<hand-back',
  '<event>',
  '<details>',
  '<summary>',
  'Q: ',
  'Speaker 1: ',
  '00:00 ',
  '(音樂',
  '(music ',
  '=?utf-8?q?',
  '=\n',
  '; ',
  '| ',
  '&& ',
  '$(',
  '<<',
  'sk-ant-',
  'ghp_',
  'Bearer ',
  'password=',
  '\u001b]',
  'xargs ',
  '${',
  '$((',
  '<<a\n',
  'cat <<a\n',
  '<<a ',
  '<title',
  '<!-- title:',
  '<shellId: ',
  'listen EPERM ',
  // Command lines: heredocs each ended on their own lines, wrappers, tests, subscripts, names, comments, redirections.
  'cat <<a\nb\na\n',
  'env ',
  '[[',
  'a[',
  'a-',
  'a#',
  '>&',
];

/**
 * A run of a mark after what makes it mean something: a URL's `)`, an attribute's spaces, a code span's; then what
 * ends it (a URL's run of punctuation is looked at only where the URL ends, at a space).
 */
const AFTER_WHAT: readonly (readonly [what: string, mark: string, end?: string])[] = [
  ['http://a', ')', ' '],
  ['http://a', '.', ' '],
  ['www.a', ')', ' '],
  ['https://a/', '('],
  ['<', ' '],
  ['</', ' '],
  ['<task-message to="', ' '],
  ['<secret name="', ' '],
  ['<a href="', '"'],
  ['`', ' '],
  ['<!--', '-'],
  ['$', ' '],
  ['**', ' '],
  ['[', ' '],
  ['(', ' '],
  ['@', 'a'],
  ['```', ' ', 'x\u2028y'],
  ['# a', ' ', 'b'],
  ['# a', '"', 'b'],
  ['# ', '['],
  ['- ', ' ', 'x\u2028y'],
  ['a:', ' ', 'x\u2028y'],
  ['1:00', ' ', 'x\u2028y'],
  ['A=', ' ', 'x\u2028y'],
  ['A=x', ' ', 'y'],
  ['hooksPath =', ' ', 'x\u2028y'],
  ['hooksPath = x', ' ', 'y'],
  ['00:01.000 --> 00:02.000\n<v', ' '],
  ['<!-- title:', ' '],
  ['<!-- summary: x', ' ', 'y'],
  ['sh -', 'c', '!'],
  ['sh -', 's', '!'],
  ['sh -', 'c', " 'x"],
  ["x='$(a)' ", '('],
  ["x='$(a)' ", '$(('],
  ['listen EPERM ', '/'],
];

/**
 * The openings of the blocks and markers Harness Relay reads in a reply, and the tags that hold data in its prompts:
 * after a hostile text, they get it past each reader's first look for its own (a reader of steps reads nothing in a
 * reply that has no `<steps`).
 */
export const OPENINGS = [
  '<steps>',
  '<task-message to="a">',
  '<task-card>',
  '<task-purpose>',
  '<task-share>',
  '<remember>',
  '<forget>',
  '<secret name="a">',
  '<command run="a">',
  '<ui>',
  '<widget>',
  '<progress status="done">',
  '<schedule>',
  '<event>',
  '<command_output>',
  '[ASK_USER]',
  '```json',
  '{"a": 1}',
];

/** Blocks a hostile text is put in, for the readers of what is inside one: its opening and its closing. */
export const BLOCKS = [
  ['<steps>', '</steps>'],
  ['<task-message to="a">', '</task-message>'],
  ['<task-card title="a">', '</task-card>'],
  ['<remember>', '</remember>'],
  ['<secret name="a">', '</secret>'],
  ['<command run="a">', '</command>'],
  ['<ui>', '</ui>'],
  ['<progress status="done">', '</progress>'],
  ['<schedule>', '</schedule>'],
  ['```relay-html', '```'],
  ['```json', '```'],
] as const;

/** `unit` repeated to at least `size` characters, then a character that closes nothing it opened. */
const run = (unit: string, size: number) => `${unit.repeat(Math.ceil(size / unit.length))}x`;

/**
 * Hostile texts of about `size` characters each, by name: `run *`, `pair *_`, `unit [a](`, `nested (`, and so on.
 */
export function hostileTexts(size: number): Map<string, string> {
  const texts = new Map<string, string>();
  for (const mark of MARKS) texts.set(`run ${JSON.stringify(mark)}`, run(mark, size));
  for (const a of PAIRED) for (const b of PAIRED) if (a !== b) texts.set(`pair ${JSON.stringify(a + b)}`, run(a + b, size));
  for (const unit of UNITS) texts.set(`unit ${JSON.stringify(unit)}`, run(unit, size));
  for (const [what, mark, end = 'x'] of AFTER_WHAT)
    texts.set(`${JSON.stringify(mark)} after ${JSON.stringify(what)}`, what + mark.repeat(size) + end);
  // Openings closed only at the end, after all the others: a reader that nests, or keeps a stack, reads them deep.
  for (const [open, close] of [
    ['(', ')'],
    ['[', ']'],
    ['{', '}'],
    ['<a>', '</a>'],
    ['<details>', '</details>'],
  ] as const) {
    const depth = Math.ceil(size / (open.length + close.length));
    texts.set(`nested ${open}`, open.repeat(depth) + close.repeat(depth));
  }
  return texts;
}

/**
 * Hostile texts joined into one text of about `size` characters, a line between each, each in a block of its own, one
 * kind after another (`inBlocks`). A run read again from each of its positions is read so whatever comes after it.
 */
export function hostileText(size: number, o: { inBlocks?: boolean } = {}): string {
  const each = Math.max(64, Math.floor(size / hostileTexts(1).size));
  return [...hostileTexts(each).values()]
    .map((text, i) => {
      if (!o.inBlocks) return text;
      const [open, close] = BLOCKS[i % BLOCKS.length]!;
      return `${open}\n${text}\n${close}`;
    })
    .join('\n');
}
