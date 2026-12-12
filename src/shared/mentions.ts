import type { Context, Script } from 'node:vm';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';
import { endBareUrls, type LinkNode } from './links';
import { mathFromMarkdown, mathSyntax } from './math';

/*
 * One @mention rule for the server (who is addressed) and the UI (which mentions are highlighted).
 * Both read the message as Markdown with the same parser (GFM, and LaTeX math: `./math`) and look only
 * at prose: text outside code (inline, fenced, indented), math, and links (including autolinked URLs
 * and e-mail addresses).
 * A bare URL ends where `endBareUrls` ends it, so Chinese text right after one is prose.
 *
 * The parser (micromark) takes more than linear time on some text: nested lists or quotes, runs of emphasis
 * markers, comments never closed (seconds for kilobytes, hours for a megabyte), and runs out of stack on deep
 * nesting. Where Node reads (the server reads every message: who is addressed), a read has a time limit that
 * grows with the text (`MARKDOWN_TIME`), at least five times what ordinary Markdown of that length takes. Past
 * it, or where the parser cannot read it (its stack runs out), the text is read as plain text, all of it prose: a
 * mention is never lost, only one in code or a link counted too. The browser has no way to stop a read; it reads
 * as the chat shows the message.
 */

/** A Markdown read's time limit where Node reads: `baseMs`, and `perCharUs` for each character of the text. */
export const MARKDOWN_TIME = { baseMs: 250, perCharUs: 10 };

/** Node's `vm`, whose time limit stops whatever runs (`withinTime()`); none in the browser. */
const vm = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process?.getBuiltinModule?.('node:vm') as
  typeof import('node:vm') | undefined;
let guard: { context: Context; script: Script } | undefined;

/** `fn()`, or undefined once it has run `ms` (stopped there, where Node runs it; run whole in the browser). */
function withinTime<T>(fn: () => T, ms: number): T | undefined {
  if (!vm) return fn();
  guard ??= { context: vm.createContext({ run: undefined }), script: new vm.Script('run()') };
  const { context, script } = guard;
  context.run = fn;
  try {
    return script.runInContext(context, { timeout: Math.ceil(ms) }) as T;
  } catch (err) {
    if ((err as { code?: string }).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') return undefined;
    throw err;
  } finally {
    context.run = undefined;
  }
}

/** The last texts read as plain text (`parse()`): read again, they cost their time limit once only. */
const plainTexts = new Set<string>();

const ASCII_WORD = /[A-Za-z0-9_-]/;

/**
 * Where one piece of prose @mentions one of `names`: a name right after `@` (at the start, or after a
 * character other than a letter, digit, `_`, `@` or `.`), case-insensitive, longest name first. Text
 * may follow the name directly (`@Builder請實作`); only an ASCII letter, digit, `_` or `-` right after a
 * name ending in one means a longer word (`@Bobby` is not `@Bob`).
 */
export function findMentions(text: string, names: string[]): { start: number; end: number; name: string }[] {
  const longestFirst = names.filter(Boolean).sort((a, b) => b.length - a.length);
  const out: { start: number; end: number; name: string }[] = [];
  if (!longestFirst.length) return out;
  for (const m of text.matchAll(/(^|[^\w@.])@/g)) {
    const start = m.index + m[0].length - 1;
    const rest = text.slice(start + 1);
    const name = longestFirst.find((n) => {
      if (rest.slice(0, n.length).toLowerCase() !== n.toLowerCase()) return false;
      const next = rest[n.length];
      return !(next && ASCII_WORD.test(next) && ASCII_WORD.test(n[n.length - 1]!));
    });
    if (name) out.push({ start, end: start + 1 + name.length, name });
  }
  return out;
}

/** The few fields of a Markdown syntax tree (mdast) node used here. */
export interface MentionNode {
  type: string;
  value?: string;
  children?: MentionNode[];
}

/** Node types whose text is not prose for mentions (code and math nodes have no text children, so they need no entry). */
export const NOT_PROSE = new Set(['link', 'linkReference', 'image', 'imageReference']);

/** Each prose text node of a Markdown tree, in document order: walked without recursion, however deep it is. */
export function proseTexts(node: MentionNode): MentionNode[] {
  const out: MentionNode[] = [];
  const stack: MentionNode[] = [...(node.children ?? [])].reverse();
  for (let child = stack.pop(); child; child = stack.pop()) {
    if (NOT_PROSE.has(child.type)) continue;
    if (child.type === 'text') out.push(child);
    else for (let i = (child.children?.length ?? 0) - 1; i >= 0; i--) stack.push(child.children![i]!);
  }
  return out;
}

/**
 * Markdown `text` as a syntax tree, read as the UI reads it (GFM, math, bare URLs ended by `endBareUrls`), within its time
 * limit; past it, or out of stack, plain text (the module's comment).
 */
function parse(text: string): MentionNode {
  const plain = { type: 'root', children: [{ type: 'text', value: text }] };
  if (plainTexts.has(text)) return plain;
  let tree: LinkNode | undefined;
  try {
    tree = withinTime(
      () => {
        const read = fromMarkdown(text, {
          extensions: [gfm(), mathSyntax()],
          mdastExtensions: [gfmFromMarkdown(), ...mathFromMarkdown()],
        }) as LinkNode;
        endBareUrls(read);
        return read;
      },
      MARKDOWN_TIME.baseMs + (text.length * MARKDOWN_TIME.perCharUs) / 1000,
    );
  } catch {
    // The parser could not read it: out of stack (a `RangeError`, or a `SyntaxError` from a regular expression it ran out in).
  }
  if (tree) return tree;
  plainTexts.add(text);
  if (plainTexts.size > 8) plainTexts.delete(plainTexts.values().next().value!);
  return plain;
}

/** Names from `names` @mentioned in Markdown `text`, in order of first mention (as given in `names`). */
export function mentionsInMarkdown(text: string, names: string[]): string[] {
  const tree = parse(text);
  const byLower = new Map(names.map((n) => [n.toLowerCase(), n]));
  const out: string[] = [];
  for (const node of proseTexts(tree)) {
    for (const m of findMentions(node.value ?? '', names)) {
      const name = byLower.get(m.name.toLowerCase())!;
      if (!out.includes(name)) out.push(name);
    }
  }
  return out;
}

/**
 * Names @mentioned in Markdown `text` that are none of `names` (case-insensitive), in order, each once:
 * mentions that reach nobody. Prose only, as for `mentionsInMarkdown`. A name made of ASCII letters,
 * digits, `_` and `-` ends where they end; any other ends at a space or punctuation, so Chinese text
 * written right after one is taken as part of it (`@小明請看`). One followed by `/` or `(` is code,
 * not a name: a package scope (`@types/node`) or a decorator (`@Component(…)`).
 */
export function unknownMentions(text: string, names: string[]): string[] {
  const tree = parse(text);
  const known = new Set(names.map((n) => n.toLowerCase()));
  const out: string[] = [];
  for (const node of proseTexts(tree)) {
    const value = node.value ?? '';
    const taken = new Set(findMentions(value, names).map((m) => m.start));
    for (const m of value.matchAll(/(^|[^\w@.])@/g)) {
      const start = m.index + m[0].length - 1;
      if (taken.has(start)) continue;
      const rest = value.slice(start + 1);
      const name = (/^[A-Za-z0-9_-]{1,32}/.exec(rest) ?? /^[\p{L}\p{N}_-]{1,32}/u.exec(rest))?.[0];
      if (!name || rest[name.length] === '/' || rest[name.length] === '(') continue;
      if (!known.has(name.toLowerCase()) && !out.some((o) => o.toLowerCase() === name.toLowerCase())) out.push(name);
    }
  }
  return out;
}
