import type { CompileContext, Extension as FromMarkdownExtension, Token } from 'mdast-util-from-markdown';
import { mathFromMarkdown as mathFlowFromMarkdown, type InlineMath } from 'mdast-util-math';
import type { Code, Construct, Effects, Extension, State, TokenizeContext, TokenType } from 'micromark-util-types';

/*
 * LaTeX math in Markdown, as agents write it, for the chat (typeset there) and the @mention rule (math
 * is not prose). Read by the Markdown parser itself, so code, links and HTML keep their own rules.
 *
 * - `$…$`: inline, so that money stays money: the opening `$` is followed by a non-space and follows
 *   no digit ("100$"), and the next `$` closes it, as in TeX, when it follows a non-space and no digit
 *   follows it (pandoc's rule); otherwise neither is math ("costs $5 and $10", "$5-$10", "100$-200$").
 * - `$$…$$` in a paragraph: displayed, on a line of its own. `\[…\]` too, when it starts a line and
 *   its first `\]` ends one (but for punctuation): elsewhere `\[` is an escaped bracket ("array\[0\]",
 *   "\[Ctrl\] + \[C\]").
 * - `\(…\)`: inline.
 * - A `$$` or `\[` line, the formula's lines, then a `$$` or `\]` line: a displayed block, its lines
 *   taken as they are (as a fenced code block's). Only once it is closed, before a blank line: until
 *   then (a reply still streaming in) it is a paragraph, never the rest of the reply, and what follows
 *   the blank line is read as it would be without it.
 *
 * Inside math a backslash and the character after it go together, so `\$` is a dollar sign and `\\)`
 * ends nothing. Math never spans a blank line (nor may a formula in LaTeX). A ```` ```math ```` code block is
 * displayed math too (`Markdown.tsx`), as on GitHub.
 */

declare module 'micromark-util-types' {
  interface TokenTypeMap {
    relayMathInline: 'relayMathInline';
    relayMathDisplay: 'relayMathDisplay';
    relayMathMarker: 'relayMathMarker';
    relayMathData: 'relayMathData';
    // micromark-extension-math's math (flow), which mdast-util-math reads.
    mathFlow: 'mathFlow';
    mathFlowFence: 'mathFlowFence';
    mathFlowFenceSequence: 'mathFlowFenceSequence';
    mathFlowValue: 'mathFlowValue';
  }
}

const DOLLAR = 36;
const BACKSLASH = 92;
const LEFT_PAREN = 40;
const RIGHT_PAREN = 41;
const LEFT_BRACKET = 91;
const RIGHT_BRACKET = 93;
const SPACE = 32;

const isLineEnding = (code: Code): boolean => code !== null && code < -2;
const isSpaceOrTab = (code: Code): boolean => code === SPACE || code === -2 || code === -1;
/** A space, tab, line ending or the end, or any other Unicode white space (`　`, a no-break space…). */
const isWhitespace = (code: Code): boolean => code === null || code < 0 || /\s/.test(String.fromCharCode(code));
const isDigit = (code: Code): boolean => code !== null && code >= 48 && code <= 57;
/** A decimal digit of any script (`1`, `１`, `١`…). */
const isAnyDigit = (code: Code): boolean => code !== null && code >= 0 && /\p{Nd}/u.test(String.fromCharCode(code));
/** Punctuation, as Unicode says (`.`, `,`, `。`, `；`…). */
const isPunctuation = (code: Code): boolean => code !== null && code >= 0 && /\p{P}/u.test(String.fromCharCode(code));

/** Whether a text construct starts a line of its paragraph: its first, or after a line ending and the next line's indent. */
function atLineStart(self: TokenizeContext): boolean {
  if (self.previous === null || isLineEnding(self.previous)) return true;
  const last = self.events[self.events.length - 1];
  return last?.[0] === 'exit' && last[1].type === 'linePrefix';
}

/** Spaces and tabs (at most `max - 1` of them), as one token of `type`, then `ok`. */
function spaces(effects: Effects, ok: State, type: TokenType, max?: number): State {
  const limit = max ? max - 1 : Infinity;
  let size = 0;
  return (code) => {
    if (!isSpaceOrTab(code)) return ok(code);
    effects.enter(type);
    return prefix(code);
  };
  function prefix(code: Code): State | undefined {
    if (isSpaceOrTab(code) && size++ < limit) {
      effects.consume(code);
      return prefix;
    }
    effects.exit(type);
    return ok(code);
  }
}

/** Math in a paragraph, or a block. */
type MathKind = 'dollar' | 'double-dollar' | 'paren' | 'bracket' | 'block-dollar' | 'block-bracket';

/**
 * Where math of each kind was looked for in vain, by parse: from an opening that found no closing
 * before its text (or its container) ended, or whose first `\]` refused it. An opening of the same kind
 * after it, before that end, finds none either (what closes depends only on the characters around the
 * closing, or on the closing line alone, and a block ends at a blank line), so it is not looked for
 * again: a paragraph of a thousand `\(`, or a thousand `\[` lines, is read once, not a thousand times.
 */
const unclosed = new WeakMap<object, Map<MathKind, { from: number; to: number }>>();

function knownUnclosed(self: TokenizeContext, kind: MathKind, at: number): boolean {
  const span = unclosed.get(self.parser)?.get(kind);
  return span !== undefined && span.from < at && at < span.to;
}

function markUnclosed(self: TokenizeContext, kind: MathKind, from: number): void {
  let spans = unclosed.get(self.parser);
  if (!spans) unclosed.set(self.parser, (spans = new Map()));
  spans.set(kind, { from, to: self.now().offset });
}

/** `$…$` (inline) and `$$…$$` (displayed) in a paragraph. */
const dollarMath: Construct = {
  name: 'relayMathDollar',
  tokenize: tokenizeDollarMath,
  // Not right after a digit ("100$", money), nor after another `$` (that one opened or closed
  // something, or was refused), unless escaped.
  previous(code) {
    if (isAnyDigit(code)) return false;
    return code !== DOLLAR || this.events[this.events.length - 1]?.[1].type === 'characterEscape';
  },
};

function tokenizeDollarMath(this: TokenizeContext, effects: Effects, ok: State, nok: State): State {
  const self = this;
  let from = 0;
  let open = 0;
  let close = 0;
  let filled = false; // some content that is not white space
  let afterSpace = false; // the last content character was white space
  let outer: Token;
  let run: Token;
  const kind = (): MathKind => (open === 1 ? 'dollar' : 'double-dollar');
  return start;

  function start(code: Code): State | undefined {
    from = self.now().offset;
    outer = effects.enter('relayMathInline');
    effects.enter('relayMathMarker');
    return opening(code);
  }

  function opening(code: Code): State | undefined {
    if (code === DOLLAR) {
      effects.consume(code);
      open++;
      return opening;
    }
    // `$$$` and more are not math; `$ x$` and a `$` on its own are not either.
    if (open > 2 || (open === 1 && isWhitespace(code)) || knownUnclosed(self, kind(), from)) return nok(code);
    if (open === 2) outer.type = 'relayMathDisplay';
    effects.exit('relayMathMarker');
    return between(code);
  }

  function between(code: Code): State | undefined {
    if (code === null) {
      markUnclosed(self, kind(), from);
      return nok(code);
    }
    if (isLineEnding(code)) {
      effects.enter('lineEnding');
      effects.consume(code);
      effects.exit('lineEnding');
      afterSpace = true;
      return between;
    }
    if (code === DOLLAR) {
      run = effects.enter('relayMathMarker');
      close = 0;
      return closing(code);
    }
    effects.enter('relayMathData');
    return data(code);
  }

  function data(code: Code): State | undefined {
    if (code === null || isLineEnding(code) || code === DOLLAR) {
      effects.exit('relayMathData');
      return between(code);
    }
    effects.consume(code);
    if (code === BACKSLASH) {
      filled = true;
      afterSpace = false;
      return escaped;
    }
    afterSpace = isWhitespace(code);
    if (!afterSpace) filled = true;
    return data;
  }

  /** The character after a backslash is part of it (`\$` is a dollar sign, `\\` a line break). */
  function escaped(code: Code): State | undefined {
    if (code === null || isLineEnding(code)) return data(code);
    effects.consume(code);
    return data;
  }

  function closing(code: Code): State | undefined {
    if (code === DOLLAR) {
      effects.consume(code);
      close++;
      return closing;
    }
    const closes = close === open && filled && (open === 2 || (!afterSpace && !isDigit(code)));
    if (closes) {
      effects.exit('relayMathMarker');
      effects.exit(outer.type);
      return ok(code);
    }
    // As in TeX, the first dollar sign after `$` ends it: one that cannot ("$5 and $10", "$5-$10")
    // means the first was no math either.
    if (open === 1) return nok(code);
    // In `$$…$$`, a single `$` is part of the formula.
    run.type = 'relayMathData';
    filled = true;
    afterSpace = false;
    return data(code);
  }
}

/** `\(…\)` (inline) and `\[…\]` (displayed) in a paragraph. */
const bracketMath: Construct = { name: 'relayMathBracket', tokenize: tokenizeBracketMath };

function tokenizeBracketMath(this: TokenizeContext, effects: Effects, ok: State, nok: State): State {
  const self = this;
  let from = 0;
  let closer = RIGHT_PAREN;
  let filled = false;
  let lineStart = false;
  let outer: Token;
  let backslash: Token;
  return start;

  function start(code: Code): State | undefined {
    from = self.now().offset;
    lineStart = atLineStart(self);
    outer = effects.enter('relayMathInline');
    effects.enter('relayMathMarker');
    effects.consume(code);
    return opening;
  }

  function opening(code: Code): State | undefined {
    if (code === LEFT_BRACKET) {
      // Displayed math starts a line: elsewhere `\[` is an escaped bracket ("array\[0\]").
      if (!lineStart) return nok(code);
      outer.type = 'relayMathDisplay';
      closer = RIGHT_BRACKET;
    } else if (code !== LEFT_PAREN) {
      return nok(code);
    }
    if (knownUnclosed(self, closer === RIGHT_PAREN ? 'paren' : 'bracket', from)) return nok(code);
    effects.consume(code);
    effects.exit('relayMathMarker');
    return between;
  }

  function between(code: Code): State | undefined {
    if (code === null) {
      markUnclosed(self, closer === RIGHT_PAREN ? 'paren' : 'bracket', from);
      return nok(code);
    }
    if (isLineEnding(code)) {
      effects.enter('lineEnding');
      effects.consume(code);
      effects.exit('lineEnding');
      return between;
    }
    if (code === BACKSLASH) {
      backslash = effects.enter('relayMathMarker');
      effects.consume(code);
      return afterBackslash;
    }
    effects.enter('relayMathData');
    return data(code);
  }

  function data(code: Code): State | undefined {
    if (code === null || isLineEnding(code) || code === BACKSLASH) {
      effects.exit('relayMathData');
      return between(code);
    }
    if (!isWhitespace(code)) filled = true;
    effects.consume(code);
    return data;
  }

  function afterBackslash(code: Code): State | undefined {
    if (code === closer) {
      // `\(\)` and `\[ \]` are no formula.
      if (!filled) return nok(code);
      // Displayed math ends its line, but for punctuation (`\].`). The first `\]` decides: one with
      // more after it ("\[Ctrl\] + \[C\]", "\[a\] or \[b\]") means the `\[` was an escaped bracket.
      if (closer === RIGHT_BRACKET) return effects.check(lineEndAfter, close, refuse)(code);
      return close(code);
    }
    return notTheEnd(code);
  }

  // So would any other `\[` before this `\]`, at the start of a line too (a backslash and the character
  // after it go together, never across lines): it is not looked for again.
  function refuse(code: Code): State | undefined {
    markUnclosed(self, 'bracket', from);
    return nok(code);
  }

  function close(code: Code): State | undefined {
    effects.consume(code);
    effects.exit('relayMathMarker');
    effects.exit(outer.type);
    return ok;
  }

  // A command (`\frac`), or a backslash and the character after it (`\\`, so `\\)` ends nothing).
  function notTheEnd(code: Code): State | undefined {
    backslash.type = 'relayMathData';
    filled = true;
    if (code === null || isLineEnding(code)) return data(code);
    effects.consume(code);
    return data;
  }
}

/** A character (`]`), then nothing but white space and punctuation to the end of its line. */
const lineEndAfter: Construct = {
  partial: true,
  tokenize(effects, ok, nok) {
    return (code) => {
      effects.enter('relayMathData');
      effects.consume(code);
      return rest;
    };
    function rest(code: Code): State | undefined {
      if (code === null || isLineEnding(code)) {
        effects.exit('relayMathData');
        return ok(code);
      }
      if (!isSpaceOrTab(code) && !isPunctuation(code)) return nok(code);
      effects.consume(code);
      return rest;
    }
  },
};

/** A displayed block: a `$$` or `\[` line, the formula's lines, and a closing line, before any blank line. */
const mathBlock: Construct = { name: 'mathFlow', tokenize: tokenizeMathBlock, concrete: true };

const nonLazyContinuation: Construct = { tokenize: tokenizeNonLazyContinuation, partial: true };

// The tokens are those of micromark-extension-math's math (flow), which mdast-util-math turns into a
// `math` node. Unlike that one, the opening line holds nothing but its fence (no "meta": `$$ x` is
// math in a paragraph), which is `$$` (a longer one is no opening) or `\[`, and a block that is not
// closed before a blank line is no block. It is concrete: the lines it reads open no list or quote.
// So, looking for its closing line, it stops at a blank line (no formula has one): the lines it read
// in vain, read again as a paragraph's, are those before it alone. When it would interrupt a paragraph
// it looks too, so that one never closed leaves the paragraph whole.
function tokenizeMathBlock(this: TokenizeContext, effects: Effects, ok: State, nok: State): State {
  const self = this;
  const tail = self.events[self.events.length - 1];
  const indent = tail && tail[1].type === 'linePrefix' ? tail[2].sliceSerialize(tail[1], true).length : 0;
  let bracket = false;
  let open = 0;
  let from = 0;
  let blank = true; // the line read so far holds only white space
  const kind = (): MathKind => (bracket ? 'block-bracket' : 'block-dollar');
  return start;

  function start(code: Code): State | undefined {
    from = self.now().offset;
    effects.enter('mathFlow');
    effects.enter('mathFlowFence');
    effects.enter('mathFlowFenceSequence');
    if (code !== BACKSLASH) return sequenceOpen(code);
    effects.consume(code);
    return bracketOpen;
  }

  function bracketOpen(code: Code): State | undefined {
    if (code !== LEFT_BRACKET) return nok(code);
    bracket = true;
    effects.consume(code);
    return afterSequenceOpen;
  }

  function sequenceOpen(code: Code): State | undefined {
    if (code === DOLLAR) {
      effects.consume(code);
      open++;
      return sequenceOpen;
    }
    return open !== 2 ? nok(code) : afterSequenceOpen(code);
  }

  function afterSequenceOpen(code: Code): State | undefined {
    effects.exit('mathFlowFenceSequence');
    return spaces(effects, fenceEnd, 'whitespace')(code);
  }

  function fenceEnd(code: Code): State | undefined {
    if (code !== null && !isLineEnding(code)) return nok(code);
    effects.exit('mathFlowFence');
    if (knownUnclosed(self, kind(), from)) return nok(code);
    return effects.attempt(nonLazyContinuation, beforeNonLazyContinuation, unclosedBlock)(code);
  }

  // Never closed: no block (a blank line, a lazy line or the end of its container ends it).
  function unclosedBlock(code: Code): State | undefined {
    markUnclosed(self, kind(), from);
    return nok(code);
  }

  function beforeNonLazyContinuation(code: Code): State | undefined {
    return effects.attempt({ tokenize: tokenizeClosingFence, partial: true }, after, contentStart)(code);
  }

  function contentStart(code: Code): State | undefined {
    return (indent ? spaces(effects, beforeContentChunk, 'linePrefix', indent + 1) : beforeContentChunk)(code);
  }

  function beforeContentChunk(code: Code): State | undefined {
    if (code === null || isLineEnding(code)) return unclosedBlock(code);
    blank = true;
    effects.enter('mathFlowValue');
    return contentChunk(code);
  }

  function contentChunk(code: Code): State | undefined {
    if (code === null || isLineEnding(code)) {
      effects.exit('mathFlowValue');
      if (code === null || blank) return unclosedBlock(code);
      return effects.attempt(nonLazyContinuation, beforeNonLazyContinuation, unclosedBlock)(code);
    }
    if (!isSpaceOrTab(code)) blank = false;
    effects.consume(code);
    return contentChunk;
  }

  function after(code: Code): State | undefined {
    effects.exit('mathFlow');
    return ok(code);
  }

  function tokenizeClosingFence(this: TokenizeContext, effects: Effects, ok: State, nok: State): State {
    let size = 0;
    const max = self.parser.constructs.disable.null?.includes('codeIndented') ? undefined : 4;
    return spaces(effects, beforeSequenceClose, 'linePrefix', max);

    function beforeSequenceClose(code: Code): State | undefined {
      effects.enter('mathFlowFence');
      effects.enter('mathFlowFenceSequence');
      if (!bracket) return sequenceClose(code);
      if (code !== BACKSLASH) return nok(code);
      effects.consume(code);
      return bracketClose;
    }

    function bracketClose(code: Code): State | undefined {
      if (code !== RIGHT_BRACKET) return nok(code);
      effects.consume(code);
      return afterSequenceClose;
    }

    function sequenceClose(code: Code): State | undefined {
      if (code === DOLLAR) {
        size++;
        effects.consume(code);
        return sequenceClose;
      }
      return size !== open ? nok(code) : afterSequenceClose(code);
    }

    function afterSequenceClose(code: Code): State | undefined {
      effects.exit('mathFlowFenceSequence');
      return spaces(effects, closed, 'whitespace')(code);
    }

    function closed(code: Code): State | undefined {
      if (code !== null && !isLineEnding(code)) return nok(code);
      effects.exit('mathFlowFence');
      return ok(code);
    }
  }
}

function tokenizeNonLazyContinuation(this: TokenizeContext, effects: Effects, ok: State, nok: State): State {
  const self = this;
  return (code) => {
    if (code === null) return ok(code);
    effects.enter('lineEnding');
    effects.consume(code);
    effects.exit('lineEnding');
    return lineStart;
  };
  function lineStart(code: Code): State | undefined {
    return self.parser.lazy[self.now().line] ? nok(code) : ok(code);
  }
}

/** The math syntax, for micromark (`fromMarkdown`'s `extensions`). */
export function mathSyntax(): Extension {
  return {
    flow: { [DOLLAR]: mathBlock, [BACKSLASH]: mathBlock },
    text: { [DOLLAR]: dollarMath, [BACKSLASH]: bracketMath },
  };
}

function enterMathText(this: CompileContext, token: Token): undefined {
  this.enter({ type: 'inlineMath', value: '' }, token);
  this.buffer();
}

function exitMathText(this: CompileContext, token: Token): undefined {
  const value = this.resume().trim();
  const node = this.stack[this.stack.length - 1] as InlineMath;
  this.exit(token);
  node.value = value;
  // As mdast-util-math's: a <code> of its formula, displayed or inline.
  const className = ['language-math', token.type === 'relayMathDisplay' ? 'math-display' : 'math-inline'];
  node.data = { hName: 'code', hProperties: { className }, hChildren: [{ type: 'text', value }] };
}

function exitMathData(this: CompileContext, token: Token): undefined {
  this.config.enter.data?.call(this, token);
  this.config.exit.data?.call(this, token);
}

/**
 * The trees `mathSyntax` makes, for `fromMarkdown` (`mdastExtensions`): `math` (a block) and
 * `inlineMath`, whose <code> is classed `math-display` or `math-inline`.
 */
export function mathFromMarkdown(): FromMarkdownExtension[] {
  return [
    mathFlowFromMarkdown(),
    {
      enter: { relayMathInline: enterMathText, relayMathDisplay: enterMathText },
      exit: { relayMathInline: exitMathText, relayMathDisplay: exitMathText, relayMathData: exitMathData },
    },
  ];
}

/** A remark plugin (react-markdown's `remarkPlugins`): Markdown read with math in it. */
export function remarkMath(this: unknown) {
  const data = (this as { data(): { micromarkExtensions?: Extension[]; fromMarkdownExtensions?: FromMarkdownExtension[][] } }).data();
  (data.micromarkExtensions ??= []).push(mathSyntax());
  (data.fromMarkdownExtensions ??= []).push(mathFromMarkdown());
}
