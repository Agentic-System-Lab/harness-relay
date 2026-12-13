import { describe, expect, it } from 'vitest';
import { MARKDOWN_TIME, markdownLimitMs, markdownMsPerChar, mentionsInMarkdown, unknownMentions } from '../src/shared/mentions';
import { stuck } from './timeouts';

describe('unknownMentions', () => {
  it('finds names the message @mentions that are not on the team, once each, in order', () => {
    expect(unknownMentions('@dddd 看一下昨天的 PR', ['Alice'])).toEqual(['dddd']);
    expect(unknownMentions('@alice and @Bob, then @bob again', ['Alice'])).toEqual(['Bob']);
    expect(unknownMentions('@Reviewer @Writer', [])).toEqual(['Reviewer', 'Writer']);
    expect(unknownMentions('nobody here', ['Alice'])).toEqual([]);
  });

  it('reads names as @mentions do: Chinese text right after a known name, and longer words', () => {
    expect(unknownMentions('@Builder請實作', ['Builder'])).toEqual([]);
    expect(unknownMentions('@Builder請實作', [])).toEqual(['Builder']); // an ASCII name ends where its letters do
    expect(unknownMentions('@小明請看', ['小明'])).toEqual([]);
    expect(unknownMentions('@小明 請看', [])).toEqual(['小明']);
    expect(unknownMentions('@Bobby', ['Bob'])).toEqual(['Bobby']); // not @Bob
    expect(mentionsInMarkdown('@Bobby', ['Bob'])).toEqual([]);
  });

  it('takes package scopes and decorators for code, and finds names in any prose', () => {
    expect(unknownMentions('Upgrade @angular/core and @types/node; keep @Component(…) and @Input()', [])).toEqual([]);
    expect(unknownMentions('@Alice and @Zed', ['Alice'])).toEqual(['Zed']);
    expect(unknownMentions('# @Head\n\n**@Bold** _@em_\n\n| a |\n|---|\n| @Cell |', [])).toEqual(['Head', 'Bold', 'em', 'Cell']);
    expect(unknownMentions('@Bob- and @Bob_', ['Bob'])).toEqual(['Bob-', 'Bob_']); // as routing reads them: not @Bob
  });

  it('looks at prose only: not code, links or e-mail addresses', () => {
    expect(unknownMentions('`@code` [@link](https://example.com) mail me@example.com\n\n```\n@block\n```', [])).toEqual([]);
    expect(unknownMentions('@ alone, or @', [])).toEqual([]);
  });

  it('reads Chinese text written right after a bare URL as prose, as the UI shows it', () => {
    expect(unknownMentions('看https://a.example/pr/1請@小明，謝謝', [])).toEqual(['小明']);
    expect(mentionsInMarkdown('看https://a.example/pr/1請@Bob處理', ['Bob'])).toEqual(['Bob']);
    expect(mentionsInMarkdown('看https://a.example/@Bob處理', ['Bob'])).toEqual([]); // still in the URL
  });
});

describe('reading Markdown within a time limit', () => {
  // Text the parser takes more than linear time on, or runs out of stack on: each longer than it reads within its limit.
  const slowTexts = {
    'runs of emphasis markers': '**_'.repeat(8_000),
    'runs of strikethrough markers': '~~_'.repeat(8_000),
    'comments never closed': '` <!-- '.repeat(7_000),
    'nested lists': '1. '.repeat(8_000),
    'lists in quotes': '> - '.repeat(6_000),
    'setext headings': 'a\n=\n'.repeat(6_000),
    'nested quotes': '>'.repeat(30_000),
  };

  it(
    'reads a message the parser would take too long on within its limit, and as plain text past it: no mention lost',
    () => {
      const before = { ...MARKDOWN_TIME };
      try {
        // A limit far under what each takes (seconds and more), so that every one is stopped, quickly; that the
        // machine's own limit is worked out as it should be, and that a read stops at a limit, are checked below.
        MARKDOWN_TIME.baseMs = 200;
        MARKDOWN_TIME.times = 0;
        for (const [what, slowText] of Object.entries(slowTexts)) {
          const text = `${slowText}\n\n@Alice, see \`@Bob\`.`;
          const started = performance.now();
          expect(mentionsInMarkdown(text, ['Alice', 'Bob']), what).toContain('Alice');
          // Read again (as the server does, for each turn that looks), it costs nothing more.
          expect(unknownMentions(`${text}`, ['Bob']), what).toEqual(['Alice']);
          expect(performance.now() - started, what).toBeLessThan(stuck(2 * markdownLimitMs(text.length) + 1_000));
        }
      } finally {
        Object.assign(MARKDOWN_TIME, before);
      }
    },
    stuck(30_000),
  );

  it('measures how fast this machine reads ordinary Markdown, once, and allows ten times that and half a second, two seconds at most', () => {
    const perChar = markdownMsPerChar();
    expect(perChar).toBeGreaterThanOrEqual(0.0005);
    expect(markdownMsPerChar()).toBe(perChar);
    expect(markdownLimitMs(10_000, 0.01)).toBe(500 + 10 * 0.01 * 10_000);
    expect(markdownLimitMs(100_000)).toBe(Math.min(2_000, MARKDOWN_TIME.baseMs + MARKDOWN_TIME.times * perChar * 100_000));
    expect(markdownLimitMs(0)).toBe(500);
    // However slow the machine, or busy while it measured: a read holds the server two seconds at most.
    expect(markdownLimitMs(MARKDOWN_TIME.maxChars, 1)).toBe(2_000);
  });

  it('reads a text longer than it may hold as plain text, without reading it as Markdown', () => {
    const text = `${'Some **bold** text and `code`.\n\n'.repeat(Math.ceil(MARKDOWN_TIME.maxChars / 31))} \`@Bob\` @Alice`;
    expect(text.length).toBeGreaterThan(MARKDOWN_TIME.maxChars);
    const started = performance.now();
    expect(mentionsInMarkdown(text, ['Alice', 'Bob'])).toEqual(['Bob', 'Alice']);
    expect(performance.now() - started).toBeLessThan(stuck(500));
  });

  it('reads ordinary Markdown as before, however long: code and links are not prose', () => {
    const plan = '## Plan\n\nSome **bold** text, `code`, a [link](https://x.y).\n\n- one\n- two\n\n```ts\nconst a = 1;\n```\n\n';
    // Long, with room to spare under its limit on a slow runner too (as long again would be past the margin: its read
    // takes more than linear time).
    const text = `${plan.repeat(600)}@Alice, see \`@Bob\` and [@Carol](https://example.com).`;
    expect(text.length).toBeGreaterThan(50_000);
    expect(mentionsInMarkdown(text, ['Alice', 'Bob', 'Carol'])).toEqual(['Alice']);
  });

  it(
    'reads a message the parser runs out of stack on as plain text, wherever the stack runs out',
    () => {
      const before = { ...MARKDOWN_TIME };
      try {
        // Time enough: only the stack ends these reads (a RangeError, or a SyntaxError from a regular expression it runs out in).
        MARKDOWN_TIME.baseMs = 60_000;
        for (const deep of ['>'.repeat(5_000), '> '.repeat(10_000), '> - '.repeat(2_000)])
          expect(mentionsInMarkdown(`${deep} @Alice \`@Bob\``, ['Alice', 'Bob'])).toEqual(['Alice', 'Bob']);
      } finally {
        Object.assign(MARKDOWN_TIME, before);
      }
    },
    stuck(20_000),
  );

  it('stops a read at its limit, whatever the parser is doing, and reads the text as plain text: in code too', () => {
    const before = { ...MARKDOWN_TIME };
    try {
      MARKDOWN_TIME.baseMs = 20;
      MARKDOWN_TIME.times = 0;
      // Hours for the parser: stopped at 20 ms (each a text not read before).
      for (const n of [100_000, 200_000]) {
        const started = performance.now();
        expect(mentionsInMarkdown(`${'**_'.repeat(n)} @Alice \`@Bob\` [@Carol](https://e.com)`, ['Alice', 'Bob', 'Carol'])).toEqual([
          'Alice',
          'Bob',
          'Carol',
        ]);
        expect(performance.now() - started).toBeLessThan(stuck(1_000));
      }
    } finally {
      Object.assign(MARKDOWN_TIME, before);
    }
  });
});
