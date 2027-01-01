import { lstatSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { parseCommandLine, parseShellSyntax, type SimpleCommand } from './commands';
import { canonicalPath } from './settings';

/*
 * Pure file-reading shell commands allowed without asking across read-only, edit and Approve-for-me
 * conversations (below full access).
 *
 * A command line qualifies only when:
 * 1. It is not a sandbox escalation (`outsideSandbox`) or a network check (`network`).
 * 2. It runs in a POSIX shell on a non-Windows platform (POSIX grammar never governs PowerShell / cmd).
 * 3. Every command in the line passes `isReadOnlyCommand()`: only POSIX whitespace (` `, `\t`, `\n`),
 *    no shell expansion, glob, brace, tilde, zsh `=cmd`, subshell, comment, background job,
 *    variable assignment, privileged wrapper, dynamic program, or non-POSIX double-quote backslash escape;
 *    no file redirection other than strictly harmless POSIX output discard/dup (`2>/dev/null`, `>/dev/null`,
 *    `1>/dev/null`, `2>&1`); every program and every option is on the strict read-only allowlist.
 * 4. If the CLI runs without an OS sandbox enforcing `protectedPaths` (Cursor, Antigravity), every
 *    file/directory operand (and any per-command `cwd` override or `cd` target, which must be an existing
 *    directory with no `~` and, for `cd`, an explicit path `/`, `./`, `../`, `.`, or `..` so `CDPATH` cannot
 *    redirect it) resolves inside the turn's readable roots (`cwd`, `addDirs`, `readDirs`, `attachmentsDir`),
 *    outside every protected path, never through a dangling or escaping symlink, never using options or
 *    programs (`jq`) that read arbitrary paths or follow symlinks, never passing directory operands to
 *    `diff`, and for recursive traversal never over a directory containing a protected path.
 *    Chained `cd` commands track all possible resulting working directories across `&&`, `||`, `;`, `\n`,
 *    and `|` (both physical and logical paths).
 *
 * `git` is intentionally excluded: even its read subcommands can run programs configured in `.git/config`
 * (`core.fsmonitor`, diff drivers, `textconv`, aliases).
 */

/**
 * The options a reading program may take without asking: `flags` (single-letter flags with no value),
 * `values` (single-letter flags that take the next word as a value), `long` (`--name` for a flag,
 * and `--name=` for `--name=value` or `--name value`); `numeric`: `-20` (head, tail); `any`: every option
 * (programs that have none that writes a file or runs another program — restricted further when unsandboxed).
 * Left out on purpose, among others: `sort -o/--output/--compress-program/-T`,
 * `find -exec/-execdir/-ok/-okdir/-delete/-fprint…/-fls`, `rg --pre/--pre-glob/-z/--search-zip/--hostname-bin`,
 * `tree -o/-R/-H`, `file -C`, `diff -l/--paginate`, `tail -f`, platform-ambiguous value flags (`ls -I/-D/-w`,
 * `od -w`).
 */
interface ReadOptions {
  flags?: string;
  values?: string;
  long?: string[];
  numeric?: boolean;
  any?: boolean;
}

const GREP: ReadOptions = {
  flags: 'abcEFGHhIiLlnoPqRrsUuVvwxyZz',
  values: 'ABCDdefm',
  long: [
    'extended-regexp',
    'fixed-strings',
    'basic-regexp',
    'perl-regexp',
    'ignore-case',
    'no-ignore-case',
    'invert-match',
    'word-regexp',
    'line-regexp',
    'count',
    'files-with-matches',
    'files-without-match',
    'line-number',
    'no-filename',
    'with-filename',
    'only-matching',
    'quiet',
    'silent',
    'recursive',
    'dereference-recursive',
    'include=',
    'exclude=',
    'exclude-dir=',
    'exclude-from=',
    'color',
    'colour',
    'max-count=',
    'after-context=',
    'before-context=',
    'context=',
    'null',
    'null-data',
    'text',
    'binary-files=',
    'regexp=',
    'file=',
    'label=',
    'line-buffered',
    'no-messages',
    'devices=',
    'directories=',
    'byte-offset',
    'initial-tab',
  ],
};

const SUMS: ReadOptions = {
  flags: 'bctwz0',
  values: 'a',
  long: ['check', 'quiet', 'status', 'strict', 'tag', 'binary', 'text', 'warn', 'zero', 'algorithm='],
};

const FD: ReadOptions = {
  // Strictly exclude -x/-X/--exec/--exec-batch (run commands), -l/--list-details (spawns ls),
  // --ignore-file (reads arbitrary files), and --base-directory/--search-path (changes search root).
  flags: 'HIisgpFu0a1L',
  values: 'detEScj',
  long: [
    'hidden',
    'no-ignore',
    'no-ignore-vcs',
    'no-ignore-parent',
    'ignore-case',
    'case-sensitive',
    'glob',
    'full-path',
    'fixed-strings',
    'unrestricted',
    'print0',
    'absolute-path',
    'follow',
    'prune',
    'one-file-system',
    'strip-cwd-prefix',
    'quiet',
    'max-depth=',
    'min-depth=',
    'exact-depth=',
    'extension=',
    'type=',
    'exclude=',
    'size=',
    'color=',
    'max-results=',
    'threads=',
  ],
};

const READ_PROGRAMS: Record<string, ReadOptions> = {
  cat: {
    flags: 'AbeEnstTuv',
    long: ['number', 'number-nonblank', 'show-all', 'show-ends', 'show-tabs', 'show-nonprinting', 'squeeze-blank'],
  },
  head: { flags: 'qvz', values: 'nc', numeric: true, long: ['lines=', 'bytes=', 'quiet', 'silent', 'verbose', 'zero-terminated'] },
  // Not -f / -F: they follow the file forever.
  tail: { flags: 'qvrz', values: 'nc', numeric: true, long: ['lines=', 'bytes=', 'quiet', 'silent', 'verbose', 'zero-terminated'] },
  // Omit short -I/-D/-w from values: BSD `ls -I`/`-w` and GNU `ls -D` take no argument, so treating them as
  // value-taking flags would skip the following operand or flag. Long `--ignore=` / `--width=` still work.
  ls: {
    flags: '1@aAbBcCdeFfgGhHiklLmnOopqrRsStTuUvWxX%,',
    long: [
      'all',
      'almost-all',
      'color',
      'colour',
      'classify',
      'directory',
      'human-readable',
      'si',
      'inode',
      'recursive',
      'reverse',
      'size',
      'sort=',
      'time=',
      'time-style=',
      'group-directories-first',
      'ignore=',
      'hide=',
      'format=',
      'full-time',
      'no-group',
      'numeric-uid-gid',
      'dereference',
      'indicator-style=',
      'width=',
      'literal',
      'quoting-style=',
      'author',
      'file-type',
    ],
  },
  pwd: { flags: 'LP' },
  echo: { flags: 'neE' },
  // No option at all: bash's `printf -v NAME` assigns a variable (PATH, IFS, or an array element whose
  // subscript bash evaluates as code).
  printf: {},
  true: { any: true },
  tr: { flags: 'cdst', long: ['complement', 'delete', 'squeeze-repeats', 'truncate-set1'] },
  rev: {},
  fold: { flags: 'bs', values: 'w', long: ['bytes', 'spaces', 'width='] },
  paste: { flags: 'sz', values: 'd', long: ['serial', 'zero-terminated', 'delimiters='] },
  comm: { flags: '123iz', long: ['check-order', 'nocheck-order', 'output-delimiter=', 'total', 'zero-terminated'] },
  wc: { flags: 'clmwL', long: ['lines', 'words', 'chars', 'bytes', 'max-line-length', 'files0-from='] },
  // Not -C / --compile (writes a compiled magic file), -z / -Z / --uncompress / --uncompress-noreport (run decompression programs).
  file: {
    flags: 'bcdhiIkLlNnprsv0',
    values: 'fF',
    long: ['brief', 'mime', 'mime-type', 'mime-encoding', 'dereference', 'no-dereference', 'keep-going', 'raw', 'special-files'],
  },
  // `-f` is forbidden unsandboxed (GNU `stat -f` is boolean `--file-system` while BSD `stat -f` takes a format).
  stat: { flags: 'FLlnqrstx', values: 'fc', long: ['dereference', 'file-system', 'terse', 'format=', 'printf='] },
  du: {
    flags: 'acdhHkLmPsxgA',
    values: 'dBt',
    long: [
      'all',
      'apparent-size',
      'bytes',
      'human-readable',
      'si',
      'summarize',
      'max-depth=',
      'total',
      'dereference',
      'one-file-system',
      'block-size=',
      'exclude=',
    ],
  },
  df: {
    flags: 'ahHiklmPTgn',
    values: 't',
    long: ['all', 'human-readable', 'si', 'inodes', 'local', 'portability', 'print-type', 'total', 'output', 'type=', 'block-size='],
  },
  // Not -o (writes its output to a file), -R (writes a file in each folder with -H), -H.
  tree: {
    flags: 'adfFgilpsuhDCnNqrtvxJ',
    values: 'LIP',
    long: ['noreport', 'dirsfirst', 'gitignore', 'charset=', 'filelimit=', 'du', 'prune', 'sort='],
  },
  // Not -z / --search-zip (runs decompression programs), --pre / --pre-glob (runs a given program), --hostname-bin.
  rg: {
    flags: 'abpiIlLnNoqsSuUvwxF.0HhcP',
    values: 'ABCegmtTjfrEMd',
    long: [
      'ignore-case',
      'smart-case',
      'case-sensitive',
      'fixed-strings',
      'word-regexp',
      'line-regexp',
      'invert-match',
      'count',
      'count-matches',
      'files',
      'files-with-matches',
      'files-without-match',
      'line-number',
      'no-line-number',
      'column',
      'heading',
      'no-heading',
      'pretty',
      'hidden',
      'no-ignore',
      'no-ignore-vcs',
      'no-ignore-parent',
      'no-ignore-dot',
      'no-ignore-global',
      'no-ignore-exclude',
      'line-buffered',
      'follow',
      'glob=',
      'iglob=',
      'type=',
      'type-not=',
      'type-list',
      'max-count=',
      'max-depth=',
      'max-filesize=',
      'context=',
      'after-context=',
      'before-context=',
      'color=',
      'colors=',
      'json',
      'vimgrep',
      'only-matching',
      'replace=',
      'sort=',
      'sortr=',
      'multiline',
      'multiline-dotall',
      'null',
      'null-data',
      'trim',
      'stats',
      'unrestricted',
      'text',
      'binary',
      'pcre2',
      'engine=',
      'threads=',
      'max-columns=',
      'max-columns-preview',
      'passthru',
      'no-messages',
      'quiet',
      'regexp=',
      'file=',
      'encoding=',
      'path-separator=',
      'ignore-file=',
      'no-config',
      'with-filename',
      'no-filename',
      'byte-offset',
      'crlf',
      'one-file-system',
      'no-require-git',
    ],
  },
  grep: GREP,
  egrep: GREP,
  fgrep: GREP,
  fd: FD,
  fdfind: FD,
  // Not -o / --output, -T (temporary files elsewhere), --compress-program (runs a program).
  sort: {
    flags: 'bdfgihMnRrsuVcCmz',
    values: 'ktS',
    long: [
      'numeric-sort',
      'general-numeric-sort',
      'human-numeric-sort',
      'month-sort',
      'version-sort',
      'random-sort',
      'reverse',
      'unique',
      'ignore-case',
      'ignore-leading-blanks',
      'dictionary-order',
      'ignore-nonprinting',
      'stable',
      'key=',
      'field-separator=',
      'check',
      'merge',
      'zero-terminated',
      'buffer-size=',
      'parallel=',
      'sort=',
    ],
  },
  cut: {
    flags: 'snzw',
    values: 'bcdf',
    long: ['bytes=', 'characters=', 'delimiter=', 'fields=', 'only-delimited', 'complement', 'output-delimiter=', 'zero-terminated'],
  },
  nl: { flags: 'p', values: 'bdfhilnsvw' },
  basename: { flags: 'az', values: 's', long: ['multiple', 'suffix=', 'zero'] },
  dirname: { flags: 'z', long: ['zero'] },
  realpath: {
    flags: 'eLmPqsz',
    long: [
      'canonicalize-existing',
      'canonicalize-missing',
      'logical',
      'physical',
      'quiet',
      'strip',
      'no-symlinks',
      'relative-to=',
      'relative-base=',
      'zero',
    ],
  },
  readlink: {
    flags: 'efmnqsvz',
    long: ['canonicalize', 'canonicalize-existing', 'canonicalize-missing', 'no-newline', 'quiet', 'silent', 'verbose', 'zero'],
  },
  which: { flags: 'as' },
  // Not -l / --paginate (runs pr). `-S` takes a value (`--starting-file=`), so it stays in `values` only.
  diff: {
    flags: 'abBcdeEfhHiNnpPqrstTuwyZ',
    values: 'CUDFIxXSL',
    long: [
      'unified',
      'context',
      'brief',
      'recursive',
      'new-file',
      'unidirectional-new-file',
      'ignore-case',
      'ignore-all-space',
      'ignore-space-change',
      'ignore-blank-lines',
      'ignore-tab-expansion',
      'ignore-trailing-space',
      'text',
      'side-by-side',
      'suppress-common-lines',
      'color',
      'exclude=',
      'exclude-from=',
      'label=',
      'strip-trailing-cr',
      'report-identical-files',
      'minimal',
      'speed-large-files',
      'normal',
      'ifdef=',
      'width=',
      'tabsize=',
      'expand-tabs',
      'initial-tab',
      'show-c-function',
      'show-function-line=',
      'ignore-matching-lines=',
      'starting-file=',
      'no-dereference',
    ],
  },
  cmp: { flags: 'blsv', values: 'in', long: ['print-bytes', 'quiet', 'silent', 'verbose', 'ignore-initial=', 'bytes='] },
  whoami: {},
  uname: {
    flags: 'amnoprsvi',
    long: ['all', 'kernel-name', 'nodename', 'kernel-release', 'kernel-version', 'machine', 'processor', 'operating-system'],
  },
  id: { flags: 'aGgnPpru', long: ['groups', 'group', 'name', 'real', 'user', 'zero'] },
  column: { flags: 'tx', values: 'cs' },
  // jq has no option that writes a file or runs a program; disallowed unsandboxed (filter `import`/`include`/`env`).
  jq: { any: true },
  // Omit `-w` from values: GNU `od -w[BYTES]` takes an optional attached argument, not a separate word.
  od: { flags: 'bcCdDeFfHhIiLlOosvXx', values: 'AjNt' },
  hexdump: { flags: 'bcCdovx', values: 'efns' },
  shasum: {
    flags: 'bcstUp0',
    values: 'a',
    long: ['algorithm=', 'binary', 'check', 'text', 'UNIVERSAL', 'portable', 'status', 'quiet', 'warn', 'strict', 'tag'],
  },
  sha256sum: SUMS,
  md5sum: SUMS,
  md5: { flags: 'pqrt', values: 's' },
};

/** Precomputed long-option lookup sets per program (avoids rebuilding Sets on every command check). */
interface CompiledReadOptions extends ReadOptions {
  longSet: Set<string>;
  longValueSet: Set<string>;
}

const COMPILED_PROGRAMS: Record<string, CompiledReadOptions> = Object.fromEntries(
  Object.entries(READ_PROGRAMS).map(([name, spec]) => [
    name,
    {
      ...spec,
      longSet: new Set((spec.long ?? []).map((l) => l.replace(/=$/, ''))),
      longValueSet: new Set((spec.long ?? []).filter((l) => l.endsWith('=')).map((l) => l.slice(0, -1))),
    },
  ]),
);

/**
 * find's options and primaries that only read (an allowlist), and those of them that take a value (which
 * may start with `-`: `-mtime -5`). Not `-exec`, `-execdir`, `-ok`, `-okdir` (run programs), `-delete`,
 * `-fprint`, `-fprint0`, `-fprintf`, `-fls` (write files).
 */
const FIND_PRIMARIES = new Set([
  '-E',
  '-H',
  '-L',
  '-P',
  '-X',
  '-d',
  '-s',
  '-x',
  '-depth',
  '-follow',
  '-xdev',
  '-mount',
  '-not',
  '-and',
  '-or',
  '-a',
  '-o',
  '-true',
  '-false',
  '-prune',
  '-print',
  '-print0',
  '-ls',
  '-empty',
  '-nouser',
  '-nogroup',
  '-readable',
  '-writable',
  '-executable',
  '-quit',
]);

const FIND_VALUES = new Set([
  '-f',
  '-name',
  '-iname',
  '-path',
  '-ipath',
  '-wholename',
  '-iwholename',
  '-regex',
  '-iregex',
  '-lname',
  '-ilname',
  '-type',
  '-xtype',
  '-maxdepth',
  '-mindepth',
  '-size',
  '-mtime',
  '-mmin',
  '-atime',
  '-amin',
  '-ctime',
  '-cmin',
  '-Btime',
  '-Bmin',
  '-newer',
  '-anewer',
  '-cnewer',
  '-perm',
  '-user',
  '-group',
  '-uid',
  '-gid',
  '-links',
  '-inum',
  '-samefile',
  '-printf',
  '-regextype',
  '-fstype',
  '-flags',
]);

/** Strictly read-only `sed -n '<N>[,<M>|$]p[;…]' [files...]` line-range print script. */
const SED_PRINT_RANGE = /^[1-9]\d*(,([1-9]\d*|\$))?p(;[1-9]\d*(,([1-9]\d*|\$))?p)*$/;

/** Unary file-existence/type predicates safe for `test [!] -<flag> <path>`. */
const TEST_FILE_FLAGS = new Set(['-e', '-f', '-d', '-r', '-w', '-x', '-s', '-L', '-h']);

/** Parse strictly read-only `test [!] -(e|f|d|r|w|x|s|L|h) <path>`, returning its path operand or undefined. */
function parseReadOnlyTest(args: readonly string[]): string | undefined {
  let i = 0;
  if (args[0] === '!') i = 1;
  if (args.length - i !== 2) return undefined;
  const flag = args[i]!;
  const target = args[i + 1]!;
  if (!TEST_FILE_FLAGS.has(flag) || !target || target === '-') return undefined;
  return target;
}

/** Parse `sed -n '<N>[,<M>|$]p' [--] [files...]`, returning its file operands or undefined when not strictly read-only. */
function parseReadOnlySed(args: readonly string[]): string[] | undefined {
  if (args.length < 2 || args[0] !== '-n' || !SED_PRINT_RANGE.test(args[1]!)) return undefined;
  const files: string[] = [];
  let afterDoubleDash = false;
  for (let i = 2; i < args.length; i++) {
    const a = args[i]!;
    if (!afterDoubleDash && a === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && a.startsWith('-') && a !== '-') return undefined;
    files.push(a);
  }
  return files;
}

/** Parse strictly read-only `cd [-L|-P] [--] <dir>`: one explicit directory operand (never bare `cd`, `cd -`, or trailing args). */
function parseReadOnlyCd(args: readonly string[]): string | undefined {
  let afterDoubleDash = false;
  let dir: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    // Reject any trailing argument after the operand (e.g. zsh `cd old new` substitution such as `cd . -P`).
    if (dir !== undefined) return undefined;
    if (!afterDoubleDash && a === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && a.startsWith('-') && a !== '-') {
      if (a !== '-L' && a !== '-P') return undefined;
      continue;
    }
    // Always reject empty or `-` (`cd -- -` still jumps to $OLDPWD in sh/bash/zsh).
    if (!a || a === '-') return undefined;
    dir = a;
  }
  return dir;
}

const UNIQ_LONG = new Set([
  'count',
  'repeated',
  'all-repeated',
  'ignore-case',
  'unique',
  'zero-terminated',
  'skip-fields',
  'skip-chars',
  'check-chars',
]);
const UNIQ_LONG_VALUES = new Set(['skip-fields', 'skip-chars', 'check-chars']);

/**
 * Parse strictly read-only `uniq [options] [input]`: allows 0 or 1 positional operand (never any
 * argument after the first operand, because BSD/POSIX `uniq INPUT OUTPUT` treats a 2nd argument —
 * even `-c` or `--` — as an output file to create/overwrite).
 */
function parseReadOnlyUniq(args: readonly string[]): string[] | undefined {
  const files: string[] = [];
  let afterDoubleDash = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (files.length > 0) return undefined; // any 2nd arg is an output file in BSD/POSIX uniq
    if (!afterDoubleDash && a === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && a.startsWith('-') && a !== '-') {
      if (a.startsWith('--')) {
        const name = a.slice(2).split('=')[0]!;
        if (!UNIQ_LONG.has(name)) return undefined;
        if (UNIQ_LONG_VALUES.has(name) && !a.includes('=')) {
          if (++i >= args.length) return undefined;
        }
        continue;
      }
      for (let k = 1; k < a.length; k++) {
        const ch = a[k]!;
        if ('cdiuDz'.includes(ch)) continue;
        if (!'fsw'.includes(ch)) return undefined;
        if (k === a.length - 1) {
          if (++i >= args.length) return undefined;
        }
        break;
      }
      continue;
    }
    files.push(a);
  }
  return files;
}

const isKnownReadProgram = (program: string): boolean =>
  program === 'find' ||
  program === 'sed' ||
  program === 'cd' ||
  program === 'uniq' ||
  program === 'test' ||
  Object.hasOwn(COMPILED_PROGRAMS, program);

/** Whether every option of a reading program's arguments is on its allowlist. */
function readOptionsOk(program: string, args: readonly string[]): boolean {
  if (program === 'sed') return parseReadOnlySed(args) !== undefined;
  if (program === 'cd') return parseReadOnlyCd(args) !== undefined;
  if (program === 'uniq') return parseReadOnlyUniq(args) !== undefined;
  if (program === 'test') return parseReadOnlyTest(args) !== undefined;
  if (program === 'find') {
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      if (!a.startsWith('-') || a === '-') continue;
      if (FIND_VALUES.has(a) || /^-newer[aBcmt]{2}$/.test(a)) i++;
      else if (!FIND_PRIMARIES.has(a)) return false;
    }
    return true;
  }
  const spec = COMPILED_PROGRAMS[program];
  if (!spec) return false;
  if (spec.any) return true;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--') return true; // the rest are operands
    if (!a.startsWith('-') || a === '-') continue;
    if (a.startsWith('--')) {
      const name = a.slice(2).split('=')[0]!;
      if (!spec.longSet.has(name)) return false;
      if (spec.longValueSet.has(name) && !a.includes('=')) i++;
      continue;
    }
    if (spec.numeric && /^-\d+$/.test(a)) continue;
    for (let k = 1; k < a.length; k++) {
      const ch = a[k]!;
      if (spec.flags?.includes(ch)) continue;
      if (!spec.values?.includes(ch)) return false;
      if (k === a.length - 1) i++; // its value is the next argument
      break;
    }
  }
  return true;
}

/**
 * The line as the shell sees its words, with quoted and escaped text masked (`_`); undefined when the
 * shell would rewrite a word before the program sees it or could split words differently from our parser:
 * any non-POSIX whitespace (`\r`, `\v`, `\f`, `\u00a0`, `\u2028`, `\u2029`) or NUL byte; any `$` or
 * backquote outside single quotes (expansions, `$'…'` and `$"…"` quoting); any backslash inside double
 * quotes other than POSIX `\"`, `\\`, or `\<newline>` (which would otherwise stay literal in bash);
 * a trailing bare backslash; and outside quotes a glob (`*`, `?`, `[`, so also `[[`), a brace (`{`),
 * a tilde, a comment (`#`), a parenthesis (subshells, `((…))`, functions), or an unclosed quote.
 */
export function shellMask(line: string): string | undefined {
  if (/[^\S \t\n]|\0/.test(line)) return undefined;
  let out = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote === "'") {
      if (ch === "'") quote = null;
      out += ch === "'" ? ch : '_';
      continue;
    }
    if (ch === '$' || ch === '`') return undefined;
    if (ch === '\\') {
      if (i + 1 >= line.length) return undefined;
      const next = line[i + 1]!;
      // Inside double quotes, POSIX sh/bash only treats `\"`, `\\`, `\<newline>` (and `$`/`backtick`,
      // already rejected above) as escapes; any other `\X` (like `"\--"`) stays literal in the shell.
      if (quote === '"' && next !== '"' && next !== '\\' && next !== '\n') return undefined;
      out += '__';
      i++;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      out += ch === '"' ? ch : '_';
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
      continue;
    }
    // Globs, braces, tilde, comments; and `(` / `)`: subshells, `(( … ))` arithmetic (which evaluates a
    // variable's value as code), function definitions.
    if ('*?[{~#()'.includes(ch)) return undefined;
    out += ch;
  }
  return quote ? undefined : out;
}

/**
 * Strictly harmless POSIX output redirections that cannot read or write any real file:
 * - discarding stdout/stderr to `/dev/null` (`2>/dev/null`, `2>>/dev/null`, `>/dev/null`,
 *   `1>/dev/null`, `>>/dev/null`, `1>>/dev/null`, with optional POSIX spaces/tabs before `/dev/null`);
 * - merging stderr into stdout (`2>&1`).
 * Excludes non-POSIX `&>`/`&>>` (parsed as background `&` + `>` in dash/ash).
 * Must stand at POSIX token boundaries so prefixes like `2>/dev/nullfoo` or `2>&10` never match.
 */
const SAFE_NULL_OR_DUP_REDIR = /(^|[ \t;\n|&])(?:[12]?>>?[ \t]*\/dev\/null|2>&1)(?=$|[ \t;\n|&])/g;

type ShellOp = '&&' | '||' | '|' | ';' | '\n';

interface MaskedSegment {
  opAfter?: ShellOp;
  inPipe: boolean;
}

interface RawSegment {
  text: string;
  opAfter?: ShellOp;
}

function splitRawSegments(s: string): RawSegment[] {
  const raw: RawSegment[] = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === '&' && s[i + 1] === '&') {
      raw.push({ text: cur, opAfter: '&&' });
      cur = '';
      i++;
    } else if (ch === '|' && s[i + 1] === '|') {
      raw.push({ text: cur, opAfter: '||' });
      cur = '';
      i++;
    } else if (ch === '|' || ch === ';' || ch === '\n') {
      raw.push({ text: cur, opAfter: ch });
      cur = '';
    } else {
      cur += ch;
    }
  }
  raw.push({ text: cur });
  return raw;
}

/**
 * Split a redirection-cleaned masked command line into non-empty command segments with their
 * separating shell operators (`&&`, `||`, `|`, `;`, `\n`). Returns `undefined` if any segment
 * consisted solely of redirections (which would otherwise drop a following `;`/`||`/`\n` barrier)
 * or if an empty segment carries an operator other than a trailing `;` or blank `\n`.
 */
function splitMaskedSegments(masked: string, cleaned: string): MaskedSegment[] | undefined {
  const maskedRaw = splitRawSegments(masked);
  const cleanedRaw = splitRawSegments(cleaned);
  if (maskedRaw.length !== cleanedRaw.length) return undefined;
  const out: MaskedSegment[] = [];
  let prevOp: ShellOp | undefined;
  for (let i = 0; i < cleanedRaw.length; i++) {
    const mSeg = maskedRaw[i]!;
    const cSeg = cleanedRaw[i]!;
    const hasCleaned = Boolean(cSeg.text.trim());
    if (!hasCleaned) {
      // Disallow redirection-only segments (e.g. `cd ./src && 2>/dev/null; cat ...`).
      if (mSeg.text.trim()) return undefined;
      // Allow only trailing empty segment after `;`/`\n`, or blank newline lines (preserving `prevOp`
      // so line continuations like `echo hi |\ncd ./sub` keep `prevOp === '|'`).
      const isLast = i === cleanedRaw.length - 1;
      if (!isLast && cSeg.opAfter !== '\n') return undefined;
      if (isLast && cSeg.opAfter !== undefined) return undefined;
      continue;
    }
    out.push({ opAfter: cSeg.opAfter, inPipe: prevOp === '|' || cSeg.opAfter === '|' });
    prevOp = cSeg.opAfter;
  }
  return out;
}

interface VerifiedReadOnlyLine {
  /** Commands from `parseCommandLine(line)`, in shell execution order. */
  primary: SimpleCommand[];
  /** Matching top-level operator metadata for `primary`. */
  segments: MaskedSegment[];
}

/**
 * Parse and validate a read-only command line, returning ordered primary commands and operator metadata
 * or `undefined` if any part fails validation.
 */
function parseVerifiedReadOnlyCommands(line: string): VerifiedReadOnlyLine | undefined {
  const masked = shellMask(line);
  if (!masked?.trim()) return undefined;
  const cleaned = masked.replace(SAFE_NULL_OR_DUP_REDIR, '$1 ');
  if (!cleaned.trim() || /[<>]/.test(cleaned) || /(^|[^&])&([^&]|$)/.test(cleaned)) return undefined;
  // Zsh `EQUALS` expansion: an unquoted word starting with `=` (`cat =ls`) expands to `/bin/ls` on macOS.
  if (/(?:^|[ \t;\n|&])=/.test(cleaned)) return undefined;
  // Every command, as the shell splits them, starts with a reading program's own name.
  const firsts = cleaned
    .split(/[;&|\n]/)
    .map((segment) => segment.trim().split(/[ \t]+/)[0] ?? '')
    .filter(Boolean);
  if (!firsts.length || !firsts.every(isKnownReadProgram)) return undefined;
  let primary: SimpleCommand[];
  let syntax: SimpleCommand[];
  try {
    primary = parseCommandLine(line);
    syntax = parseShellSyntax(line);
  } catch {
    return undefined;
  }
  const commands = [...primary, ...syntax]; // every command of both readings
  if (!primary.length || !commands.length) return undefined;
  const ok = commands.every((c) => {
    if (c.privileged.length || c.dynamic || c.exact || c.assignments.length) return false;
    const [program, ...args] = c.args;
    if (!program || !isKnownReadProgram(program)) return false;
    return readOptionsOk(program, args);
  });
  if (!ok) return undefined;
  const segments = splitMaskedSegments(masked, cleaned);
  if (!segments) return undefined;
  return { primary, segments };
}

/**
 * A command line that only reads, as bash will run it: no word the shell rewrites (`shellMask`: no
 * expansion, glob, brace, tilde, zsh `=cmd`, non-POSIX whitespace, or ambiguous double-quote escape),
 * no background job, and no redirection except harmless `/dev/null` discard or `2>&1`; each command
 * begins with a reading program named on its own (not `./cat`, not behind `xargs`, `env`, `nohup`,
 * `eval`, a shell, a variable set for it or on its own, a reserved word), and each of its options
 * is on that program's allowlist (`readOptionsOk`).
 */
export function isReadOnlyCommand(line: string): boolean {
  return parseVerifiedReadOnlyCommands(line) !== undefined;
}

// --- Unsandboxed path containment ----------------------------------------------------------------

/** Programs that never open filesystem paths from their arguments. */
const NO_PATH_PROGRAMS = new Set(['pwd', 'echo', 'printf', 'true', 'tr', 'basename', 'dirname', 'whoami', 'uname', 'id', 'which']);

/** Options that read indirect path lists, follow symlinks, or vary across BSD/GNU: disallowed without a sandbox. */
const UNSANDBOXED_FORBIDDEN: Record<string, { short?: string; long?: readonly string[] }> = {
  wc: { long: ['files0-from'] },
  file: { short: 'fF' },
  stat: { short: 'f' },
  hexdump: { short: 'f' },
  diff: { short: 'rX', long: ['recursive', 'exclude-from'] },
  realpath: { long: ['relative-to', 'relative-base'] },
  shasum: { short: 'c', long: ['check'] },
  sha256sum: { short: 'c', long: ['check'] },
  md5sum: { short: 'c', long: ['check'] },
  ls: { short: 'LH', long: ['dereference'] },
  du: { short: 'LH', long: ['dereference'] },
  tree: { short: 'l' },
  rg: { short: 'fL', long: ['file', 'ignore-file', 'follow'] },
  fd: { short: 'L', long: ['follow'] },
  fdfind: { short: 'L', long: ['follow'] },
  // On macOS, BSD `grep -r` and `grep -d recurse` follow symlinks by default; disallow recursive/device grep without a sandbox.
  grep: { short: 'fdDrR', long: ['file', 'recursive', 'dereference-recursive', 'exclude-from', 'directories', 'devices'] },
  egrep: { short: 'fdDrR', long: ['file', 'recursive', 'dereference-recursive', 'exclude-from', 'directories', 'devices'] },
  fgrep: { short: 'fdDrR', long: ['file', 'recursive', 'dereference-recursive', 'exclude-from', 'directories', 'devices'] },
};

/** Leading find flags before path operands that never follow symlinks. */
const FIND_SAFE_LEADING_FLAGS = new Set(['-P', '-E', '-X', '-d', '-s', '-x']);
const FIND_UNSANDBOXED_FORBIDDEN = new Set(['-L', '-H', '-follow', '-xtype', '-samefile', '-newer', '-anewer', '-cnewer']);

interface ExtractedPaths {
  paths: string[];
  /** Whether any listed directory may be traversed recursively (must not contain a protected path). */
  subtreeCheck: boolean;
  /** Whether every non-stdin operand must be a regular file (prevents `diff dir1 dir2` symlink dereference). */
  requireRegularFile?: boolean;
}

/**
 * Extract the filesystem path operands of a verified read-only command for unsandboxed containment checks.
 * Returns undefined if the command uses a program (`jq`) or option disallowed without a sandbox (e.g.
 * symlink traversal, indirect file lists, or module imports).
 */
function extractUnsandboxedPaths(program: string, args: readonly string[]): ExtractedPaths | undefined {
  if (NO_PATH_PROGRAMS.has(program)) return { paths: [], subtreeCheck: false };
  // `jq` filters can load arbitrary `.json`/`.jq` files via `import`/`include`/`modulemeta` and read `env`.
  if (program === 'jq') return undefined;
  if (program === 'sed') {
    const files = parseReadOnlySed(args);
    return files ? { paths: files, subtreeCheck: false } : undefined;
  }
  if (program === 'uniq') {
    const files = parseReadOnlyUniq(args);
    return files ? { paths: files, subtreeCheck: false } : undefined;
  }
  if (program === 'test') {
    const target = parseReadOnlyTest(args);
    return target ? { paths: [target], subtreeCheck: false } : undefined;
  }
  if (program === 'find') {
    const paths: string[] = [];
    let inPaths = true;
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      if (FIND_UNSANDBOXED_FORBIDDEN.has(a) || /^-newer[aBcmt]{2}$/.test(a)) return undefined;
      if (inPaths) {
        if (a === '-f') {
          if (i + 1 >= args.length) return undefined;
          paths.push(args[++i]!);
          continue;
        }
        if (FIND_SAFE_LEADING_FLAGS.has(a)) continue;
        if (a.startsWith('-') || a === '(' || a === ')' || a === '!' || a === ',') {
          inPaths = false;
        } else {
          paths.push(a);
          continue;
        }
      }
      if (FIND_VALUES.has(a)) i++;
    }
    return { paths: paths.length ? paths : ['.'], subtreeCheck: true };
  }

  const spec = COMPILED_PROGRAMS[program];
  if (!spec || spec.any) return undefined;
  const forbidden = UNSANDBOXED_FORBIDDEN[program];
  const positional: string[] = [];
  let afterDoubleDash = false;
  let hasExplicitPattern = false;
  let rgFilesOnly = false;
  let lsRecursive = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (!afterDoubleDash && a === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && a.startsWith('-') && a !== '-') {
      if (a.startsWith('--')) {
        const name = a.slice(2).split('=')[0]!;
        if (forbidden?.long?.includes(name)) return undefined;
        if (name === 'regexp') hasExplicitPattern = true;
        if (program === 'rg' && (name === 'files' || name === 'type-list')) rgFilesOnly = true;
        if (program === 'ls' && name === 'recursive') lsRecursive = true;
        if (spec.longValueSet.has(name) && !a.includes('=')) i++;
        continue;
      }
      if (spec.numeric && /^-\d+$/.test(a)) continue;
      for (let k = 1; k < a.length; k++) {
        const ch = a[k]!;
        if (forbidden?.short?.includes(ch)) return undefined;
        if (ch === 'e' && (program === 'rg' || program === 'grep' || program === 'egrep' || program === 'fgrep')) {
          hasExplicitPattern = true;
        }
        if (program === 'ls' && ch === 'R') lsRecursive = true;
        if (spec.values?.includes(ch)) {
          if (k === a.length - 1) i++;
          break;
        }
      }
      continue;
    }
    positional.push(a);
  }

  if (program === 'rg') {
    const paths = hasExplicitPattern || rgFilesOnly ? positional : positional.slice(1);
    return { paths: paths.length ? paths : ['.'], subtreeCheck: true };
  }
  if (program === 'fd' || program === 'fdfind') {
    const paths = positional.length > 1 ? positional.slice(1) : ['.'];
    return { paths, subtreeCheck: true };
  }
  if (program === 'grep' || program === 'egrep' || program === 'fgrep') {
    const paths = hasExplicitPattern ? positional : positional.slice(1);
    return { paths, subtreeCheck: false };
  }
  if (program === 'ls') {
    return { paths: positional.length ? positional : ['.'], subtreeCheck: lsRecursive };
  }
  if (program === 'du' || program === 'tree') {
    return { paths: positional.length ? positional : ['.'], subtreeCheck: true };
  }
  if (program === 'diff') {
    // `diff dir1 dir2` / `diff file dir` dereferences symlinks inside directory operands by default.
    return { paths: positional, subtreeCheck: true, requireRegularFile: true };
  }
  return { paths: positional, subtreeCheck: false };
}

const normCase = (p: string, platform: NodeJS.Platform): string => (platform === 'darwin' ? p.toLowerCase() : p);

/** Whether `target` is equal to or inside `dir` (case-insensitive on macOS; handles `..`-prefixed filenames). */
function isWithin(target: string, dir: string, platform: NodeJS.Platform): boolean {
  const rel = relative(normCase(dir, platform), normCase(target, platform));
  return rel === '' || (rel !== '..' && !rel.startsWith('../') && !rel.startsWith('..\\') && !isAbsolute(rel));
}

function isRegularFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Whether a single path operand stays within `roots` and never touches or encloses `denied`. */
function safeUnsandboxedPath(
  operand: string,
  cwd: string,
  roots: readonly { lex: string; real: string }[],
  denied: readonly { lex: string; real: string }[],
  subtreeCheck: boolean,
  platform: NodeJS.Platform,
  requireRegularFile = false,
): boolean {
  if (operand === '-') return true; // stdin
  if (!operand || operand.includes('\0')) return false;
  const lex = resolve(cwd, operand);
  // Fail closed on a dangling symlink (cannot confirm its target stays inside readable roots).
  try {
    if (lstatSync(lex).isSymbolicLink()) {
      try {
        realpathSync.native(lex);
      } catch {
        return false;
      }
    }
  } catch {
    // Non-existent path: canonicalPath resolves its deepest existing ancestor below.
  }
  const real = canonicalPath(lex);
  if (!roots.some((r) => isWithin(real, r.real, platform))) return false;
  if (denied.some((d) => isWithin(real, d.real, platform) || isWithin(lex, d.lex, platform))) return false;
  if (requireRegularFile && !isRegularFile(real)) return false;
  if (subtreeCheck && !isRegularFile(real)) {
    if (denied.some((d) => isWithin(d.real, real, platform) || isWithin(d.lex, lex, platform))) return false;
  }
  return true;
}

/** Keys a CLI tool's `rawInput` may use to override a command's working directory. */
const COMMAND_CWD_KEYS = ['Cwd', 'cwd', 'workingDirectory', 'working_directory', 'workdir', 'directory', 'dir'] as const;

/**
 * The per-command working directory override in a tool's `rawInput`:
 * - `undefined`: none specified (runs in the turn's `cwd`);
 * - `string`: the non-empty directory override;
 * - `null`: present in an unreadable shape (callers must fail closed).
 */
export function extractCommandCwd(input: Record<string, unknown> | undefined): string | null | undefined {
  if (!input) return undefined;
  let found: string | undefined;
  for (const key of COMMAND_CWD_KEYS) {
    if (!(key in input) || input[key] === undefined) continue;
    const v = input[key];
    if (typeof v !== 'string' || !v.trim()) return null;
    if (found !== undefined && found !== v) return null;
    found = v;
  }
  return found;
}

/** Inputs to the shared read-only command auto-allow rule (`allowReadOnlyCommand`). */
export interface ReadOnlyCommandCheck {
  /** Shell command line as it will run. */
  command: string | undefined;
  /**
   * Whether the command runs inside an OS sandbox that enforces `protectedPaths` (`denyRead`).
   * Unsandboxed callers (Cursor, Antigravity) require strict workspace path containment.
   */
  sandboxed: boolean;
  /** Whether approving this request would run the command outside the CLI's sandbox. */
  outsideSandbox?: boolean;
  /** Whether this request is a network connection check (`MuseToolCall.network`, `SandboxNetworkAccess`). */
  network?: boolean;
  /** Shell dialect; only POSIX `sh`/`bash` is parsed (`'other'` / PowerShell is never auto-allowed). */
  shell?: 'posix' | 'other';
  /** Working directory for resolving relative operands when `!sandboxed`. */
  cwd?: string;
  /** Per-command working directory override (`extractCommandCwd`): `null` or `~` fails closed. */
  commandCwd?: string | null;
  /** Additional readable directories (`addDirs`, `readDirs`, `attachmentsDir`) when `!sandboxed`. */
  readRoots?: readonly string[];
  /** Paths the run must never read (`protectedPaths`: browser profiles, relay DB, project denials). */
  protectedPaths?: readonly string[];
  /** Operating system platform (defaults to `process.platform`). */
  platform?: NodeJS.Platform;
}

/**
 * Single source of truth for whether a shell command may run without asking because it only reads files.
 * Applies below full access (`read-only`, `edit`, and Approve-for-me, which runs CLIs as `edit`) while
 * keeping sandbox escalations, network requests, PowerShell/Windows shells, and unsandboxed escapes
 * gated by the usual approval rules.
 */
export function allowReadOnlyCommand(input: ReadOnlyCommandCheck): boolean {
  if (input.outsideSandbox || input.network) return false;
  const platform = input.platform ?? process.platform;
  if (input.shell === 'other' || platform === 'win32') return false;
  const line = input.command;
  if (!line) return false;
  const verified = parseVerifiedReadOnlyCommands(line);
  if (!verified) return false;
  if (input.sandboxed) return true;

  // Unsandboxed CLI: every operand of every command must stay inside the turn's readable roots
  // and away from every protected path.
  if (!input.cwd || input.commandCwd === null) return false;
  const roots = [input.cwd, ...(input.readRoots ?? [])]
    .filter(Boolean)
    .map((dir) => ({ lex: resolve(dir), real: canonicalPath(resolve(dir)) }));
  if (!roots.length) return false;
  const denied = (input.protectedPaths ?? []).filter(Boolean).map((p) => ({ lex: resolve(p), real: canonicalPath(resolve(p)) }));

  let effectiveCwd = canonicalPath(resolve(input.cwd));
  let effectiveLogCwd = resolve(input.cwd);
  if (input.commandCwd !== undefined) {
    // Reject tilde overrides (`~/.ssh`) and non-existent or non-directory cwd overrides.
    if (input.commandCwd === '~' || /^~[\\/]/.test(input.commandCwd)) return false;
    if (!safeUnsandboxedPath(input.commandCwd, input.cwd, roots, denied, false, platform)) return false;
    effectiveLogCwd = resolve(input.cwd, input.commandCwd);
    effectiveCwd = canonicalPath(effectiveLogCwd);
    if (!isDirectory(effectiveCwd)) return false;
  }

  const { primary, segments } = verified;
  if (primary.length !== segments.length) return false;

  interface CwdState {
    phys: string;
    log: string;
  }
  const dedupCwds = (list: readonly CwdState[]): CwdState[] => {
    const seen = new Set<string>();
    const out: CwdState[] = [];
    for (const item of list) {
      const key = `${item.phys}\0${item.log}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(item);
      }
    }
    return out;
  };
  const baseDirsOf = (list: readonly CwdState[]): string[] => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of list) {
      for (const b of [item.phys, canonicalPath(item.log)]) {
        if (!seen.has(b)) {
          seen.add(b);
          out.push(b);
        }
      }
    }
    return out;
  };

  // Track all possible working directories across chained `cd` commands and POSIX control operators
  // (`&&`, `||`, `;`, `\n`, `|`) so every subsequent command is validated under every cwd it could run in.
  let cwds: CwdState[] = [{ phys: effectiveCwd, log: effectiveLogCwd }];
  let failedCwds: CwdState[] = [];
  let inOrChain = false;
  const MAX_POSSIBLE_CWDS = 8;

  for (let i = 0; i < primary.length; i++) {
    const [program, ...args] = primary[i]!.args;
    const seg = segments[i]!;
    if (!program) return false;

    if (program === 'cd') {
      const dir = parseReadOnlyCd(args);
      if (!dir) return false;
      // Without an OS sandbox, reject bare relative names (`cd foo`) that POSIX `CDPATH` could redirect.
      if (dir !== '.' && dir !== '..' && !isAbsolute(dir) && !dir.startsWith('./') && !dir.startsWith('../')) return false;
      const nextCwds: CwdState[] = [];
      for (const c of cwds) {
        if (!safeUnsandboxedPath(dir, c.phys, roots, denied, false, platform)) return false;
        const nextPhys = canonicalPath(resolve(c.phys, dir));
        if (!isDirectory(nextPhys)) return false;
        const nextLog = resolve(c.log, dir);
        if (!safeUnsandboxedPath(dir, c.log, roots, denied, false, platform)) return false;
        const nextLogReal = canonicalPath(nextLog);
        if (!isDirectory(nextLogReal)) return false;
        // Preserve the invariant `phys === canonicalPath(log)` so logical (`cd -L`) and physical
        // (`cd -P`) symlink branches stay independently tracked across subsequent `cd` steps.
        nextCwds.push({ phys: nextLogReal, log: nextLog });
        if (nextPhys !== nextLogReal) {
          nextCwds.push({ phys: nextPhys, log: nextPhys });
        }
      }
      if (seg.inPipe) {
        // `cd` inside a pipeline runs in a subshell on bash/dash, but in the current shell when it
        // is the last pipeline stage on zsh/ksh/bash-lastpipe: conservatively keep both outcomes.
        const both = dedupCwds([...cwds, ...nextCwds]);
        if (seg.opAfter === '&&') {
          failedCwds = dedupCwds([...failedCwds, ...cwds]);
          cwds = both;
        } else if (seg.opAfter === '||') {
          inOrChain = true;
          cwds = dedupCwds([...both, ...failedCwds]);
          failedCwds = [];
        } else if (seg.opAfter === ';' || seg.opAfter === '\n') {
          cwds = dedupCwds([...both, ...failedCwds]);
          failedCwds = [];
          inOrChain = false;
        } else {
          cwds = both;
        }
      } else if (seg.opAfter === '&&' && !inOrChain) {
        failedCwds = dedupCwds([...failedCwds, ...cwds]);
        cwds = dedupCwds(nextCwds);
      } else if (seg.opAfter === '&&') {
        // Inside an `||` chain (`cd A || cd B && cmd`), `cmd` may run after either branch succeeded.
        failedCwds = dedupCwds([...failedCwds, ...cwds]);
        cwds = dedupCwds([...cwds, ...nextCwds]);
      } else if (seg.opAfter === '||') {
        inOrChain = true;
        cwds = dedupCwds([...cwds, ...nextCwds, ...failedCwds]);
        failedCwds = [];
      } else {
        cwds = dedupCwds([...cwds, ...nextCwds, ...failedCwds]);
        failedCwds = [];
        inOrChain = false;
      }
      if (cwds.length > MAX_POSSIBLE_CWDS || failedCwds.length > MAX_POSSIBLE_CWDS) return false;
      continue;
    }

    const extracted = extractUnsandboxedPaths(program, args);
    if (!extracted) return false;
    const bases = baseDirsOf(cwds);
    for (const base of bases) {
      if (
        !extracted.paths.every((p) =>
          safeUnsandboxedPath(p, base, roots, denied, extracted.subtreeCheck, platform, extracted.requireRegularFile),
        )
      ) {
        return false;
      }
    }
    if (seg.opAfter === '&&') {
      failedCwds = dedupCwds([...failedCwds, ...cwds]);
    } else if (seg.opAfter === '||') {
      inOrChain = true;
      cwds = dedupCwds([...cwds, ...failedCwds]);
      failedCwds = [];
    } else if (seg.opAfter === ';' || seg.opAfter === '\n') {
      cwds = dedupCwds([...cwds, ...failedCwds]);
      failedCwds = [];
      inOrChain = false;
    }
    if (cwds.length > MAX_POSSIBLE_CWDS || failedCwds.length > MAX_POSSIBLE_CWDS) return false;
  }
  return true;
}
