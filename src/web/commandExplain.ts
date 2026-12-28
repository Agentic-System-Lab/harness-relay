/*
 * What a command an agent asks to run does, in plain words, for the line an approval card shows above
 * the command. Pure: the command's text in, the actions it takes out, each a key the locales word
 * (`approval.explain`). Not a parser of the shell, and no part of what is allowed (the card shows the
 * command, and "always allow" reads it with `src/server/commands.ts`): a reading of the programs it
 * names, good enough to tell a person what the command is about, which errs toward saying a program's
 * name rather than guessing what it does. It reads POSIX shells' syntax, and PowerShell's common
 * commands by name.
 */

/**
 * One thing a command does, in the order it first does it. `name`: the program (`program`), the language
 * of the code it runs (`code`), or the project's script it runs (`script`).
 */
export type CommandAction = { key: PlainAction } | { key: 'code' | 'program' | 'script'; name: string };

/** The actions said without a name. */
export type PlainAction =
  | 'look'
  | 'read'
  | 'search'
  | 'create'
  | 'copy'
  | 'move'
  | 'delete'
  | 'write'
  | 'permissions'
  | 'network'
  | 'remote'
  | 'install'
  | 'uninstall'
  | 'publish'
  | 'package'
  | 'build'
  | 'docker'
  | 'processes'
  | 'stop'
  | 'open'
  | 'archive'
  | 'media'
  | 'admin'
  | 'github'
  | 'git-read'
  | 'git-save'
  | 'git-push'
  | 'git-fetch'
  | 'git-change';

/** At most this many actions are said; a longer command ends with "and more". */
export const EXPLAIN_LIMIT = 4;

/** Programs whose action does not depend on their arguments (PowerShell's commands and aliases among them). */
const PROGRAMS: Record<string, PlainAction> = {
  ls: 'look',
  find: 'look',
  tree: 'look',
  du: 'look',
  df: 'look',
  stat: 'look',
  file: 'look',
  pwd: 'look',
  wc: 'look',
  which: 'look',
  realpath: 'look',
  dirname: 'look',
  basename: 'look',
  dir: 'look',
  'get-childitem': 'look',
  gci: 'look',
  'get-item': 'look',
  'test-path': 'look',
  'resolve-path': 'look',
  cat: 'read',
  head: 'read',
  tail: 'read',
  less: 'read',
  more: 'read',
  nl: 'read',
  bat: 'read',
  jq: 'read',
  diff: 'read',
  cmp: 'read',
  awk: 'read',
  strings: 'read',
  xxd: 'read',
  hexdump: 'read',
  od: 'read',
  'get-content': 'read',
  gc: 'read',
  grep: 'search',
  egrep: 'search',
  fgrep: 'search',
  rg: 'search',
  ag: 'search',
  ack: 'search',
  'select-string': 'search',
  sls: 'search',
  findstr: 'search',
  mkdir: 'create',
  md: 'create',
  touch: 'create',
  ln: 'create',
  mktemp: 'create',
  'new-item': 'create',
  ni: 'create',
  cp: 'copy',
  ditto: 'copy',
  copy: 'copy',
  'copy-item': 'copy',
  cpi: 'copy',
  robocopy: 'copy',
  xcopy: 'copy',
  mv: 'move',
  move: 'move',
  ren: 'move',
  'move-item': 'move',
  mi: 'move',
  'rename-item': 'move',
  rm: 'delete',
  rmdir: 'delete',
  rd: 'delete',
  unlink: 'delete',
  trash: 'delete',
  shred: 'delete',
  del: 'delete',
  erase: 'delete',
  'remove-item': 'delete',
  ri: 'delete',
  tee: 'write',
  truncate: 'write',
  patch: 'write',
  dd: 'write',
  'set-content': 'write',
  'add-content': 'write',
  ac: 'write',
  'out-file': 'write',
  'tee-object': 'write',
  chmod: 'permissions',
  chown: 'permissions',
  chgrp: 'permissions',
  chflags: 'permissions',
  xattr: 'permissions',
  icacls: 'permissions',
  takeown: 'permissions',
  'set-acl': 'permissions',
  curl: 'network',
  wget: 'network',
  http: 'network',
  nc: 'network',
  ping: 'network',
  dig: 'network',
  nslookup: 'network',
  'invoke-webrequest': 'network',
  iwr: 'network',
  'invoke-restmethod': 'network',
  irm: 'network',
  ssh: 'remote',
  scp: 'remote',
  sftp: 'remote',
  npx: 'package',
  pnpx: 'package',
  bunx: 'package',
  uvx: 'package',
  pipx: 'package',
  cmake: 'build',
  tsc: 'build',
  vitest: 'build',
  jest: 'build',
  pytest: 'build',
  playwright: 'build',
  gradle: 'build',
  mvn: 'build',
  docker: 'docker',
  podman: 'docker',
  'docker-compose': 'docker',
  ps: 'processes',
  pgrep: 'processes',
  lsof: 'processes',
  top: 'processes',
  'get-process': 'processes',
  gps: 'processes',
  tasklist: 'processes',
  kill: 'stop',
  pkill: 'stop',
  killall: 'stop',
  'stop-process': 'stop',
  spps: 'stop',
  taskkill: 'stop',
  open: 'open',
  'xdg-open': 'open',
  start: 'open',
  'start-process': 'open',
  saps: 'open',
  'invoke-item': 'open',
  ii: 'open',
  tar: 'archive',
  zip: 'archive',
  unzip: 'archive',
  gzip: 'archive',
  gunzip: 'archive',
  '7z': 'archive',
  'expand-archive': 'archive',
  'compress-archive': 'archive',
  ffmpeg: 'media',
  ffprobe: 'media',
  magick: 'media',
  convert: 'media',
  sips: 'media',
  sudo: 'admin',
  doas: 'admin',
  gh: 'github',
};

/** Interpreters: the language of the code they run. */
const CODE: Record<string, string> = {
  python: 'Python',
  python3: 'Python',
  node: 'Node.js',
  deno: 'Deno',
  ruby: 'Ruby',
  perl: 'Perl',
  php: 'PHP',
  osascript: 'AppleScript',
  'invoke-expression': 'PowerShell',
  iex: 'PowerShell',
};

/** Shells: what they run with `-c` (`bash -lc '…'`), or as code of their own. */
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash', 'fish', 'powershell', 'pwsh', 'cmd']);

/** Programs that run a here-document's lines as commands (`bash <<'EOF'`, `ssh host <<EOF`, `docker exec -i c sh <<EOF`). */
const RUNS_LINES = new Set([...SHELLS, 'ssh', 'su']);

/** A project's package managers: installing with them, publishing, or running the project's scripts. */
const PROJECT_PACKAGES = new Set(['npm', 'pnpm', 'yarn', 'bun']);
/** The system's and a language's package managers: installing, removing, or looking at what is installed. */
const SYSTEM_PACKAGES = new Set([
  'pip',
  'brew',
  'apt',
  'apt-get',
  'dnf',
  'yum',
  'pacman',
  'zypper',
  'gem',
  'winget',
  'choco',
  'port',
  'composer',
]);
const INSTALL = new Set(['install', 'i', 'add', 'ci', 'sync', 'get', 'upgrade', 'update', 'up', 'lock', '-S', '-Syu']);
const UNINSTALL = new Set(['uninstall', 'remove', 'rm', 'un', 'purge', 'autoremove', '-R', '-Rs']);
/** A project's package manager's subcommands that only look (`npm ls`). */
const PACKAGE_LOOKS = new Set([
  'ls',
  'list',
  'll',
  'la',
  'view',
  'info',
  'show',
  'search',
  'outdated',
  'why',
  'explain',
  'audit',
  'help',
  'doctor',
  'whoami',
  'root',
  'bin',
  'prefix',
  'freeze',
  'check',
]);
/** The project's package manager runs one of its own tools, not a script (`npm exec`, `pnpm dlx`, `npm init vite`). */
const PACKAGE_TOOLS = new Set(['x', 'exec', 'dlx', 'create', 'init']);
/** A project's package manager's options that take a value (`pnpm --filter web build`). */
const PACKAGE_VALUED = new Set(['--filter', '-F', '--prefix', '-C', '--dir', '--cwd', '-w', '--workspace', '--loglevel']);
/** Runners that run the rest of the line in the project's environment (`uv run pytest`, `bundle exec rake`). */
const RUNNERS: Record<string, string> = { uv: 'run', poetry: 'run', pipenv: 'run', bundle: 'exec', hatch: 'run', pdm: 'run', rye: 'run' };

/** Programs that only start another: the action is the program they start. Their options that take a value. */
const WRAPPERS: Record<string, Set<string>> = {
  env: new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string']),
  time: new Set(['-f', '-o']),
  timeout: new Set(['-s', '--signal', '-k', '--kill-after']),
  gtimeout: new Set(['-s', '--signal', '-k', '--kill-after']),
  nohup: new Set(),
  nice: new Set(['-n', '--adjustment']),
  command: new Set(),
  exec: new Set(['-a']),
  xargs: new Set([
    '-I',
    '-i',
    '-n',
    '-P',
    '-L',
    '-l',
    '-d',
    '-E',
    '-e',
    '-s',
    '-a',
    '--arg-file',
    '--delimiter',
    '--max-args',
    '--max-procs',
    '--replace',
  ]),
  caffeinate: new Set(['-t', '-w']),
  stdbuf: new Set(['-i', '-o', '-e']),
  'foreach-object': new Set(),
  '%': new Set(),
};

/** Programs that, after a pipe, only trim or shape what the command before them printed: no action of their own. */
const FILTERS = new Set([
  'head',
  'tail',
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'sort',
  'uniq',
  'wc',
  'awk',
  'sed',
  'cut',
  'tr',
  'jq',
  'column',
  'less',
  'more',
  'cat',
  'nl',
  'fold',
  'fmt',
  'select-object',
  'select',
  'where-object',
  'where',
  '?',
  'sort-object',
  'format-table',
  'ft',
  'format-list',
  'fl',
  'out-string',
  'out-host',
  'measure-object',
  'measure',
  'convertto-json',
  'convertfrom-json',
  'findstr',
  'select-string',
  'sls',
]);

/** Words that change nothing a person needs told: moving into a folder, printing a line, setting a variable. */
const SILENT = new Set([
  'cd',
  'pushd',
  'popd',
  'echo',
  'printf',
  'true',
  'false',
  'set',
  'export',
  'unset',
  'sleep',
  'wait',
  'test',
  '[',
  '[[',
  'exit',
  'local',
  'declare',
  'typeset',
  'readonly',
  'shift',
  'read',
  'clear',
  'date',
  'whoami',
  'uname',
  'hostname',
  'id',
  'set-location',
  'sl',
  'push-location',
  'pop-location',
  'write-host',
  'write-output',
  'write-error',
  'start-sleep',
  'get-date',
  'get-location',
  'out-null',
  'let',
]);

/** The shell's words before a command (`then rm x`): what follows is the command. */
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!']);
/** The shell's words that start or end a block without running anything themselves (`for f in *`, `done`). */
const BLOCK_WORDS = new Set(['for', 'select', 'case', 'esac', 'done', 'fi', 'function', 'foreach']);

/** git's subcommands that only read (`git status`), and those that read only some ways (`git branch`, `git tag`…, below). */
const GIT_READS = new Set([
  'status',
  'log',
  'diff',
  'show',
  'blame',
  'rev-parse',
  'ls-files',
  'ls-tree',
  'describe',
  'shortlog',
  'grep',
  'rev-list',
  'cat-file',
  'merge-base',
  'show-ref',
  'for-each-ref',
  'whatchanged',
  'name-rev',
  'check-ignore',
  'count-objects',
  'help',
  'version',
  'var',
  'difftool',
]);
const GIT_SAVES = new Set(['add', 'stage', 'commit', 'init']);
const GIT_FETCHES = new Set(['pull', 'fetch', 'clone', 'submodule', 'lfs']);
const GIT_CHANGES = new Set([
  'checkout',
  'switch',
  'reset',
  'restore',
  'merge',
  'rebase',
  'cherry-pick',
  'revert',
  'clean',
  'rm',
  'mv',
  'worktree',
  'apply',
  'am',
  'gc',
  'prune',
  'update-ref',
  'symbolic-ref',
  'update-index',
  'filter-branch',
  'filter-repo',
  'replace',
  'sparse-checkout',
  'bisect',
  'maintenance',
  'repack',
  'pack-refs',
  'notes',
]);
/** ssh's options that take a value (`ssh -i key -p 22 host uptime`). */
const SSH_VALUED = new Set([
  '-b',
  '-c',
  '-D',
  '-E',
  '-e',
  '-F',
  '-I',
  '-i',
  '-J',
  '-L',
  '-l',
  '-m',
  '-O',
  '-o',
  '-p',
  '-Q',
  '-R',
  '-S',
  '-W',
  '-w',
  '-B',
]);
/** git's global options that take a value (`git -C dir push`). */
const GIT_VALUED = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env']);

/** A program's name as it is said: its file's name, without the folder, the case or Windows' extension. */
const program = (word: string) =>
  (
    word
      .replace(/^[{(]+/, '')
      .split(/[\\/]/)
      .pop() ?? word
  )
    .toLowerCase()
    .replace(/\.(exe|cmd|bat|ps1|com)$/, '');

/** A here-document waiting for its lines: its delimiter, whether `<<-` strips tabs, and what its lines are. */
interface HereDoc {
  word: string;
  tabs: boolean;
  /** Its delimiter is not quoted: the shell runs the `$( )` and backticks in its lines. */
  expands: boolean;
  /** It is given to a program that runs its lines as commands (`bash <<'EOF'`). */
  commands: boolean;
}

/**
 * A here-document's delimiter after `<<`, `i` the index of its second `<`: the word, whether `<<-` strips
 * tabs, whether it is quoted, and the index of its last character. None for arithmetic's `<<` (`1 << 4`):
 * a number or a variable after it.
 */
function delimiterAt(text: string, i: number): { word: string; tabs: boolean; quoted: boolean; end: number } | undefined {
  let j = i;
  const tabs = text[j + 1] === '-';
  if (tabs) j++;
  while (text[j + 1] === ' ' || text[j + 1] === '\t') j++;
  let raw = '';
  while (j + 1 < text.length && !/[\s;&|<>()]/.test(text[j + 1]!)) raw += text[++j];
  const word = raw.replace(/['"\\]/g, '');
  if (!word || /^\d+$/.test(word) || word.startsWith('$')) return undefined;
  return { word, tabs, quoted: word !== raw, end: j };
}

/** The here-documents' lines after the line that ends at `i` (its newline): each one's text, and the index of the last character they take. */
function bodiesAt(text: string, i: number, docs: readonly { word: string; tabs: boolean }[]): { bodies: string[]; end: number } {
  let at = i + 1;
  const bodies: string[] = [];
  for (const doc of docs) {
    const lines: string[] = [];
    while (at < text.length) {
      const nl = text.indexOf('\n', at);
      const stop = nl < 0 ? text.length : nl;
      const line = text.slice(at, stop).replace(/\r$/, '');
      at = stop + 1;
      if ((doc.tabs ? line.replace(/^\t+/, '') : line) === doc.word) break;
      lines.push(line);
    }
    bodies.push(lines.join('\n'));
  }
  return { bodies, end: Math.min(at, text.length) - 1 };
}

/**
 * A backtick in double quotes runs a command only when its pair comes before the quote ends; else it is
 * PowerShell's escape (`"Done`n"`), a character of the word.
 */
function backtickCloses(text: string, i: number): boolean {
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === '\\') j++;
    else if (text[j] === '`') return true;
    else if (text[j] === '"') return false;
  }
  return false;
}

/** The index of the `"` that closes the double-quoted text opening at `i`, past the substitutions in it. */
function quoteEnd(text: string, i: number): number {
  for (let j = i + 1; j < text.length; j++) {
    const c = text[j];
    if (c === '\\') j++;
    else if (c === '"') return j;
    else if ((c === '$' && text[j + 1] === '(') || (c === '`' && backtickCloses(text, j))) j = substitutionEnd(text, j);
    // PowerShell's escape: the character after it is the text's (`"He said `"hi"`).
    else if (c === '`') j++;
  }
  return text.length - 1;
}

/**
 * The index of the last character of the substitution that starts at `i` (`$(` … `)`, or a backtick's
 * pair): its parentheses counted outside quotes and here-documents' lines (a commit message's `(part 1`).
 */
function substitutionEnd(text: string, i: number): number {
  if (text[i] === '`') {
    const j = text.indexOf('`', i + 1);
    return j < 0 ? text.length - 1 : j;
  }
  let depth = 1;
  const docs: { word: string; tabs: boolean }[] = [];
  for (let j = i + 2; j < text.length; j++) {
    const c = text[j];
    if (c === '\\') j++;
    else if (c === "'") {
      const k = text.indexOf("'", j + 1);
      if (k < 0) return text.length - 1;
      j = k;
    } else if (c === '"') j = quoteEnd(text, j);
    else if (c === '`' || (c === '$' && text[j + 1] === '(')) j = substitutionEnd(text, j);
    else if (c === '<' && text[j + 1] === '<' && text[j + 2] !== '<') {
      const doc = delimiterAt(text, j + 1);
      if (doc) docs.push(doc);
      j = doc ? doc.end : j + 1;
    } else if (c === '\n' && docs.length) {
      j = bodiesAt(text, j, docs).end;
      docs.length = 0;
    } else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return j;
  }
  return text.length - 1;
}

/** The command a substitution from `i` to `end` runs; none for arithmetic (`$(( 1 + 2 ))`). */
function substitutionBody(text: string, i: number, end: number): string | undefined {
  if (text[i] === '`') return text.slice(i + 1, text[end] === '`' && end > i ? end : end + 1);
  if (text[i + 2] === '(') return undefined;
  return text.slice(i + 2, text[end] === ')' ? end : end + 1);
}

/** The commands run in a text by `$( … )` and backticks (an unquoted here-document's lines). */
function substitutions(text: string): string[] {
  const found: string[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if ((text[i] === '$' && text[i + 1] === '(') || text[i] === '`') {
      const end = substitutionEnd(text, i);
      const body = substitutionBody(text, i, end);
      if (body !== undefined) found.push(body);
      i = end;
    }
  }
  return found;
}

/**
 * Words of a command line, the shell's operators apart (`&&`, `||`, `;`, `|`, a redirection's `>`), quotes
 * kept together: `["ls", "-la", "&&", "rm", "x"]`. A here-document's lines are left out, but for what runs
 * of them: all of them when a shell is given them, else the `$( )` and backticks of an unquoted one; so
 * are comments. What `$( )` and backticks run in a double-quoted word follows the line, as commands of
 * their own.
 */
function words(command: string, depth = 0): string[] {
  const out: string[] = [];
  /** Commands of the substitutions inside double quotes, added at the end. */
  const quoted: string[] = [];
  let word = '';
  let quote: string | undefined;
  /** Where the current command's words start in `out`. */
  let partStart = 0;
  const docs: HereDoc[] = [];
  const flush = () => {
    if (word) out.push(word);
    word = '';
  };
  const separate = (op = ';') => {
    flush();
    out.push(op);
    partStart = out.length;
  };
  const nested = (text: string) => (depth < 8 ? words(text, depth + 1) : ['sh']);
  /** The here-documents' lines after the line that ends at `i`; returns where that line's text ends. */
  const readBodies = (i: number): number => {
    const { bodies, end } = bodiesAt(command, i, docs);
    docs.forEach((doc, n) => {
      if (doc.commands) append(out, nested(bodies[n]!));
      else if (doc.expands) for (const sub of substitutions(bodies[n]!)) append(out, nested(sub));
    });
    docs.length = 0;
    return end;
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (quote) {
      if (c === quote) quote = undefined;
      // In double quotes a backslash escapes only these (a Windows path keeps its backslashes).
      else if (c === '\\' && quote === '"' && /["\\$`]/.test(command[i + 1] ?? '')) word += command[++i];
      else if (quote === '"' && ((c === '$' && command[i + 1] === '(') || (c === '`' && backtickCloses(command, i)))) {
        // What `$( )` and backticks run in double quotes runs too: read after the line.
        const end = substitutionEnd(command, i);
        const body = substitutionBody(command, i, end);
        if (body !== undefined) append(quoted, nested(body));
        word += command.slice(i, end + 1);
        i = end;
      } else if (quote === '"' && c === '`') {
        // PowerShell's escape: the character after it is the word's (`"He said `"hi"`, `"Done`n"`).
        word += c + (command[i + 1] ?? '');
        i++;
      } else word += c;
      continue;
    }
    if (c === '\\' && i + 1 < command.length) {
      // A line continued on the next. Before a letter the backslash stays (PowerShell's and Windows' paths,
      // `.\setup.ps1`), which changes no program's name (`\rm` is `rm`).
      if (command[i + 1] === '\n') i++;
      else if (/[A-Za-z0-9._-]/.test(command[i + 1]!)) word += command[i] + command[++i];
      else word += command[++i];
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      continue;
    }
    if (c === '#' && !word) {
      while (i + 1 < command.length && command[i + 1] !== '\n') i++;
      continue;
    }
    if (c === '$' && command[i + 1] === '(') {
      // `$(( 1 + 2 ))`: arithmetic, part of the word.
      if (command[i + 2] === '(') {
        const end = command.indexOf('))', i);
        word += command.slice(i, end < 0 ? undefined : end + 2);
        i = end < 0 ? command.length : end + 1;
        continue;
      }
      // `$( … )`: its command is a part of the line of its own, as a subshell's `( … )` is.
      separate();
      i++;
      continue;
    }
    // PowerShell's line continued on the next (a backtick at the end of the line).
    if (c === '`' && /^\r?\n/.test(command.slice(i + 1, i + 3))) {
      i += command[i + 1] === '\r' ? 2 : 1;
      continue;
    }
    // `(( n = 1 << 4 ))`: arithmetic, which runs nothing (unless it holds a command line: then read as one).
    const forLoop = out.length === partStart + 1 && out[partStart] === 'for';
    if (c === '(' && command[i + 1] === '(' && !word && (out.length === partStart || forLoop)) {
      const end = command.indexOf('))', i);
      if (end >= 0 && (forLoop || !/[;\n|&`'"]|\$\(/.test(command.slice(i + 2, end)))) {
        separate();
        i = end + 1;
        continue;
      }
    }
    if (c === '\n') {
      flush();
      if (docs.length) i = readBodies(i);
      separate();
      continue;
    }
    if (/\s/.test(c)) {
      flush();
      continue;
    }
    // A group's braces (`{ make; }`) stand alone; in a word they are its own (`${HOME}`, find's `{}`).
    const brace = (c === '{' || c === '}') && !word && /[\s;]|^$/.test(command[i + 1] ?? '');
    if (c === '&' || c === '|' || c === ';' || c === '(' || c === ')' || c === '`' || brace) {
      if (c === '|' && command[i + 1] === '|') {
        separate('||');
        i++;
      } else if (c === '&' && command[i + 1] === '&') {
        separate('&&');
        i++;
      } else if (c === '&' && command[i + 1] === '>') {
        // `&> file`: both streams to the file, not a background job.
        flush();
        out.push('>');
        i++;
      } else separate(c === '|' ? '|' : ';');
      continue;
    }
    if (c === '>' || c === '<') {
      // `2>err.log`, `exec 3>out.txt`: the descriptor's number belongs to the redirection.
      let op = /^\d+$/.test(word) ? word : '';
      if (op) word = '';
      else flush();
      op += c;
      while (/[<>&]/.test(command[i + 1] ?? '') || (command[i + 1] === '|' && op.endsWith('>'))) op += command[++i];
      const doc = op === '<<' && out[partStart] !== 'let' ? delimiterAt(command, i) : undefined;
      if (doc) {
        // A here-document: its lines are commands when a shell (or ssh) is given them, else text.
        i = doc.end;
        const runsLines = out.slice(partStart).some((w) => RUNS_LINES.has(program(w)));
        docs.push({ word: doc.word, tabs: doc.tabs, expands: !doc.quoted, commands: runsLines });
        out.push('<<', doc.word);
        continue;
      }
      // Arithmetic's `<<` (`let x=1<<2`) is taken as a here-string's, whose word is no file.
      out.push(op === '<<' ? '<<<' : op);
      continue;
    }
    word += c;
  }
  flush();
  return out.concat(quoted);
}

/** `list`'s words as a command line of their own, added to `into` (a loop: a long script spread into a call overflows the stack). */
function append(into: string[], list: readonly string[]) {
  into.push(';');
  for (const w of list) into.push(w);
  into.push(';');
}

/** Whether a redirection writes to a file (not only the terminal's streams, or nowhere). */
const writesFile = (op: string, target: string | undefined) =>
  /^\d*>[>|]?$/.test(op) &&
  target !== undefined &&
  !/^&?\d$/.test(target) &&
  !/^\/dev\/(null|stdout|stderr)$/i.test(target) &&
  target.toLowerCase() !== '$null';

/** The words after a program's options, skipping the values of those in `valued`. */
function afterOptions(args: string[], valued: ReadonlySet<string> = new Set()): string[] {
  let i = 0;
  while (i < args.length && args[i]!.startsWith('-') && args[i] !== '-') i += valued.has(args[i]!) ? 2 : 1;
  return args.slice(i);
}

/** What a git command does, by its subcommand and, for those that only sometimes change something, its arguments. */
function gitAction(args: string[]): CommandAction {
  let i = 0;
  while (i < args.length && args[i]!.startsWith('-')) i += GIT_VALUED.has(args[i]!) ? 2 : 1;
  const sub = args[i];
  const rest = args.slice(i + 1);
  const options = rest.filter((w) => w.startsWith('-'));
  const plain = rest.filter((w) => !w.startsWith('-'));
  if (sub === undefined || GIT_READS.has(sub)) return { key: 'git-read' };
  if (GIT_SAVES.has(sub)) return { key: 'git-save' };
  if (sub === 'push' || sub === 'send-email') return { key: sub === 'push' ? 'git-push' : 'network' };
  if (GIT_FETCHES.has(sub) || sub === 'ls-remote') return { key: sub === 'ls-remote' ? 'network' : 'git-fetch' };
  if (GIT_CHANGES.has(sub)) return { key: 'git-change' };
  // Listing them reads; anything else (`branch -D main`, `tag -d v1`, `remote set-url`, `config core.hooksPath x`) changes them.
  if (sub === 'branch')
    return {
      key:
        plain.length ||
        options.some(
          (o) =>
            !/^(-[avlr]+|--(list|all|remotes|verbose|show-current|contains|merged|no-merged|sort|format|color|no-color|column|points-at)(=.*)?)$/.test(
              o,
            ),
        )
          ? 'git-change'
          : 'git-read',
    };
  if (sub === 'tag')
    return {
      key:
        (plain.length && !options.some((o) => /^(-l|--list|--contains|--points-at|--merged|--no-merged)$/.test(o))) ||
        options.some((o) => o === '-d' || o === '--delete')
          ? 'git-change'
          : 'git-read',
    };
  if (sub === 'remote')
    return { key: plain[0] === 'update' ? 'git-fetch' : plain[0] && !['show', 'get-url'].includes(plain[0]) ? 'git-change' : 'git-read' };
  if (sub === 'stash') return { key: plain[0] === 'list' || plain[0] === 'show' ? 'git-read' : 'git-change' };
  if (sub === 'reflog') return { key: plain[0] === 'expire' || plain[0] === 'delete' ? 'git-change' : 'git-read' };
  if (sub === 'config')
    return {
      key:
        !options.some((o) => /^(--unset|--unset-all|--add|--replace-all|--rename-section|--remove-section|--edit|-e)$/.test(o)) &&
        !['set', 'unset', 'rename-section', 'remove-section', 'edit'].includes(plain[0] ?? '') &&
        (options.some((o) => /^(--get|--get-all|--get-regexp|--list|-l|--show-origin)$/.test(o)) ||
          ['get', 'list'].includes(plain[0] ?? '') ||
          plain.length === 1)
          ? 'git-read'
          : 'git-change',
    };
  // Any other (`git credential fill`, an alias): said by its name.
  return { key: 'program', name: `git ${sub}` };
}

/** What a project's package manager does (`npm install`, `npm run deploy`, `pnpm build`, `bun x.ts`). */
function packageAction(name: string, rest: string[]): CommandAction[] {
  const args = afterOptions(rest, PACKAGE_VALUED);
  const sub = args[0];
  if (sub === undefined) return [{ key: name === 'npm' ? 'look' : 'install' }];
  // `yarn npm publish`: Yarn's own npm commands.
  if (name === 'yarn' && sub === 'npm')
    return [args[1] === 'publish' ? { key: 'publish' } : { key: 'program', name: `yarn npm ${args[1] ?? ''}`.trim() }];
  if (INSTALL.has(sub)) return [{ key: 'install' }];
  if (UNINSTALL.has(sub)) return [{ key: 'uninstall' }];
  if (sub === 'publish') return [{ key: 'publish' }];
  if (PACKAGE_TOOLS.has(sub)) return [{ key: 'package' }];
  if (sub === 'audit' && args.includes('fix')) return [{ key: 'install' }];
  if (PACKAGE_LOOKS.has(sub)) return [{ key: 'look' }];
  if (sub === 'run' || sub === 'run-script') {
    const script = afterOptions(args.slice(1), PACKAGE_VALUED)[0];
    return [script ? { key: 'script', name: script } : { key: 'look' }];
  }
  if (sub === 'test' || sub === 't' || sub === 'start' || sub === 'stop' || sub === 'restart')
    return [{ key: 'script', name: sub === 't' ? 'test' : sub }];
  // Bun runs a file itself, and has its own bundler and test runner.
  if (name === 'bun') {
    if (sub === 'build' || sub === 'test') return [{ key: 'build' }];
    if (/[./\\]/.test(sub)) return [{ key: 'code', name: 'Bun' }];
  }
  // npm's other commands (`npm config set`), said by name; the others' are the project's scripts (`pnpm dev`).
  return [name === 'npm' ? { key: 'program', name: `npm ${sub}` } : { key: 'script', name: sub }];
}

/** The actions of one simple command: its words, from a program to the next operator. */
function actionsOf(parts: string[], afterPipe: boolean, depth: number): CommandAction[] {
  const out: CommandAction[] = [];
  const args: string[] = [];
  let hereDoc = false;
  for (let i = 0; i < parts.length; i++) {
    const w = parts[i]!;
    if (w === '<<') hereDoc = true;
    if (/^\d*[<>]/.test(w)) {
      const target = parts[i + 1];
      if (writesFile(w, target)) out.push({ key: 'write' });
      i++;
      continue;
    }
    args.push(w);
  }
  // Variables set for the command, and programs that only start another (with the values of their options).
  let at = 0;
  while (at < args.length) {
    const w = args[at]!;
    const wrapper = WRAPPERS[program(w)];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w) || /^\$env:[^=]+=/i.test(w)) at++;
    else if (wrapper) {
      // `env -S "rm -rf x"`: the string is the command line.
      const split = program(w) === 'env' ? args.findIndex((a, n) => n > at && /^(-S|--split-string)$/.test(a)) : -1;
      if (split > 0 && args[split + 1] !== undefined)
        return [...(depth < 6 ? readLine(args.slice(split + 1).join(' '), depth + 1) : [{ key: 'code', name: 'shell' } as const]), ...out];
      at++;
      while (at < args.length && (args[at]!.startsWith('-') || (program(w).includes('timeout') && /^\d+(\.\d+)?[smhd]?$/.test(args[at]!))))
        at += wrapper.has(args[at]!.replace(/=.*/, '')) && !args[at]!.includes('=') ? 2 : 1;
    } else break;
  }
  const words = args.slice(at);
  const first = words[0];
  if (!first) return out;
  // `$(echo rm) -rf x`: the program is what a substitution printed, which only running it tells.
  if (/^-/.test(first)) return [{ key: 'code', name: 'shell' }, ...out];
  // PowerShell's `$r = git push`, `$x=npm publish`: the command whose value it keeps. A value that is no
  // command it knows (`$env:FOO = "1"`) is said as nothing, not as a program of that name.
  const assigned = /^\$[\w:]+=?$/.test(first) && (first.endsWith('=') || words[1] === '=');
  const inline = /^\$[\w:]+=(.+)$/.exec(first);
  if (assigned || inline) {
    const value = inline ? [inline[1]!, ...words.slice(1)] : words.slice(first.endsWith('=') ? 1 : 2);
    const actions = value.length ? actionsOf(value, false, depth) : [];
    return actions.every((a) => a.key === 'program' && !/[\\/.]/.test(a.name)) ? out : actions.concat(out);
  }
  let name = program(first);
  if (/^pip\d*(\.\d+)?$/.test(name)) name = 'pip';
  const rest = words.slice(1);
  const with_ = (actions: CommandAction[]) => [...actions, ...out];
  if (afterPipe && FILTERS.has(name) && !(name === 'sed' && rest.some((w) => /^-[a-zA-Z]*i/.test(w) || w === '--in-place'))) return out;
  if (SILENT.has(name) || BLOCK_WORDS.has(name)) return out;
  // `if test -f x; then rm x; fi`: the commands inside.
  if (KEYWORDS.has(name)) return with_(actionsOf(rest, false, depth));
  const read = (line: string): CommandAction[] => (depth < 6 ? readLine(line, depth + 1) : [{ key: 'code', name: 'shell' }]);
  /** A line that runs what it downloads or computes (`bash -c "$(curl …)"`): its commands, and the code it runs. */
  const runs = (line: string): CommandAction[] => [
    ...read(line),
    ...(/\$\(|`|<\(/.test(line) ? [{ key: 'code', name: 'shell' } as const] : []),
  ];
  // `sudo -u root rm x`, `sudo sh -c '…'`: as the system's administrator, then what it runs.
  if (PROGRAMS[name] === 'admin') {
    const after = afterOptions(rest, new Set(['-u', '-g', '-C', '-D', '-h', '-p', '-R', '-r', '-T', '-U']));
    const shell = rest.some((w) => /^-[a-zA-Z]*[si]$/.test(w) && !w.startsWith('--'));
    return with_([
      { key: 'admin' },
      ...(after.length ? actionsOf(after, false, depth) : shell ? [{ key: 'code', name: 'shell' } as const] : []),
    ]);
  }
  // `bash -lc 'rm x'`, `powershell -Command "…"`: what it is given to run, read as a command line.
  if (SHELLS.has(name)) {
    const powershell = name === 'powershell' || name === 'pwsh';
    const command = rest.findIndex((w) =>
      powershell ? /^-(c|command|encodedcommand|e|ec)$/i.test(w) : name === 'cmd' ? /^\/[ck]$/i.test(w) : /^-[a-zA-Z]*c[a-zA-Z]*$/.test(w),
    );
    if (command >= 0) {
      const script = rest.slice(command + 1).find((w) => !/^-/.test(w));
      if (/^-(encodedcommand|e|ec)$/i.test(rest[command]!)) return with_([{ key: 'code', name: 'PowerShell' }]);
      if (script !== undefined) return with_(runs(name === 'cmd' ? rest.slice(command + 1).join(' ') : script));
    }
    // `bash ./deploy.sh`: the script, by its name.
    const file = afterOptions(
      rest,
      new Set(['-o', '+o', '-O', '+O', '--rcfile', '--init-file', '-ExecutionPolicy', '-executionpolicy']),
    )[0];
    if (file && file !== '-') return with_([{ key: 'program', name: file.split(/[\\/]/).pop() || file }]);
    // `bash <<'EOF'`: its lines are read as commands of their own (`words()`).
    if (hereDoc) return out;
    return with_([{ key: 'code', name: powershell ? 'PowerShell' : name === 'cmd' ? 'cmd' : 'shell' }]);
  }
  // `eval "rm x"`: the line it is given.
  if (name === 'eval') return with_(runs(rest.join(' ')));
  // `trap 'rm -rf /tmp/x' EXIT`: what it runs later.
  if (name === 'trap') return with_(rest[0] && !rest[0].startsWith('-') && rest.length > 1 ? read(rest[0]) : []);
  // `source ./setup.sh`, `. ./x.sh`: the script, by its name; `source <(curl …)`, what it downloads.
  if (name === 'source' || name === '.')
    return with_(rest[0] ? [{ key: 'program', name: rest[0].split(/[\\/]/).pop() || rest[0] }] : [{ key: 'code', name: 'shell' }]);
  // `su -c 'rm x' root`: as another user (the administrator, often), then the line it runs.
  if (name === 'su') {
    const command = rest.findIndex((w) => w === '-c' || w === '--command');
    return with_([
      { key: 'admin' },
      ...(command >= 0 && rest[command + 1] !== undefined ? runs(rest[command + 1]!) : [{ key: 'code', name: 'shell' } as const]),
    ]);
  }
  if (name === 'git') return with_([gitAction(rest)]);
  // `find . -delete`, `find . -exec rm {} ;`: what it does with each file it finds.
  if (name === 'find') {
    const exec = rest.findIndex((w) => w === '-exec' || w === '-execdir' || w === '-ok' || w === '-okdir');
    return with_([
      { key: 'look' },
      ...(rest.includes('-delete') ? [{ key: 'delete' } as const] : []),
      ...(exec >= 0
        ? actionsOf(
            rest.slice(exec + 1).filter((w) => w !== '{}' && w !== '+'),
            false,
            depth,
          )
        : []),
    ]);
  }
  // rsync copies, to another computer (`host:/path`) and deleting there with `--delete`.
  if (name === 'rsync')
    return with_([
      { key: 'copy' },
      ...(rest.some((w) => !w.startsWith('-') && /^[^/\\:]+:/.test(w) && !/^[A-Za-z]:[\\/]/.test(w)) ? [{ key: 'remote' } as const] : []),
      ...(rest.some((w) => w.startsWith('--delete') || w === '--remove-source-files') ? [{ key: 'delete' } as const] : []),
    ]);
  if (name === 'sed' || name === 'perl') {
    if (rest.some((w) => /^-[a-zA-Z]*i/.test(w) || w === '--in-place')) return with_([{ key: 'write' }]);
    if (name === 'sed') return with_([{ key: 'read' }]);
  }
  // `python3 -m pip install x`, `python -m pytest`: the module's own action.
  const language = CODE[name] ?? (/^python\d*(\.\d+)?$/.test(name) ? 'Python' : undefined);
  if (language === 'Python' && rest[0] === '-m' && rest[1]) {
    const module = rest[1].toLowerCase();
    if (module === 'pip') return with_(actionsOf(['pip', ...rest.slice(2)], false, depth));
    if (module === 'pytest' || module === 'unittest') return with_([{ key: 'build' }]);
    if (module === 'venv' || module === 'virtualenv') return with_([{ key: 'create' }]);
  }
  if (language) return with_([{ key: 'code', name: language }]);
  // `uv run pytest`, `bundle exec rake test`: what it runs.
  const runner = RUNNERS[name];
  if (runner && rest[0] === runner)
    return with_(actionsOf(afterOptions(rest.slice(1), new Set(['--with', '--python', '-p', '--project', '--directory'])), false, depth));
  if (name === 'uv' && rest[0] === 'pip') return with_(actionsOf(['pip', ...rest.slice(1)], false, depth));
  if (name === 'uv' || name === 'poetry' || name === 'pipenv' || name === 'cargo' || name === 'go') {
    const sub = afterOptions(rest)[0];
    if (sub === 'publish') return with_([{ key: 'publish' }]);
    if (sub && (INSTALL.has(sub) || sub === 'tool')) return with_([{ key: 'install' }]);
    if (sub && UNINSTALL.has(sub)) return with_([{ key: 'uninstall' }]);
    if (sub === 'run' && (name === 'cargo' || name === 'go')) return with_([{ key: 'code', name: name === 'go' ? 'Go' : 'Rust' }]);
    return with_([name === 'cargo' || name === 'go' ? { key: 'build' } : { key: 'program', name }]);
  }
  // Publishing reaches other people.
  if ((name === 'gem' && rest[0] === 'push') || (name === 'twine' && rest[0] === 'upload')) return with_([{ key: 'publish' }]);
  if (PROJECT_PACKAGES.has(name)) return with_(packageAction(name, rest));
  if (SYSTEM_PACKAGES.has(name)) {
    // `pacman -S x`: its subcommand is an option.
    const verb = name === 'pacman' ? rest[0] : afterOptions(rest)[0];
    return with_([{ key: verb && INSTALL.has(verb) ? 'install' : verb && UNINSTALL.has(verb) ? 'uninstall' : 'look' }]);
  }
  // `make deploy`, `just test`: the project's target by its name; `make` alone builds.
  if (name === 'make' || name === 'just' || name === 'task' || name === 'rake') {
    const target = afterOptions(rest, new Set(['-C', '-f', '-j', '--directory', '--file']))[0];
    return with_([target && !target.includes('=') ? { key: 'script', name: target } : { key: 'build' }]);
  }
  // `ssh host rm -rf x`: on another computer, then what it runs there.
  if (name === 'ssh') {
    // Options may follow the host too (`ssh host -p 2222 'rm -rf x'`).
    const remote = afterOptions(afterOptions(rest, SSH_VALUED).slice(1), SSH_VALUED);
    return with_([{ key: 'remote' }, ...(remote.length ? read(remote.join(' ')) : [])]);
  }
  // PowerShell's downloads: `(New-Object Net.WebClient).DownloadString(…)`, an address alone.
  if (
    (name === 'new-object' && rest.some((w) => /webclient|httpclient/i.test(w))) ||
    /^[a-z][a-z0-9+.-]*:\/\//i.test(first) ||
    /^\.?download(string|file|data)/i.test(name)
  )
    return with_([{ key: 'network' }]);
  // `.Invoke()`, `.Trim()`: a method of what came before, nothing of its own.
  if (/^\.[a-z]/i.test(first) && !first.includes('/') && !first.includes('\\')) return out;
  const key = PROGRAMS[name];
  // `cat > notes.md <<EOF`: what it is given, not a file it reads.
  if (key === 'read' && hereDoc && !rest.some((w) => !w.startsWith('-'))) return out;
  if (key) return with_([{ key }]);
  // A script of the project (`./scripts/check.sh`), or any other program: said by its name.
  return with_([
    {
      key: 'program',
      name:
        first
          .replace(/^[{(]+/, '')
          .split(/[\\/]/)
          .pop() || first,
    },
  ]);
}

/** The actions of a command line, each once, in order. */
function readLine(command: string, depth: number): CommandAction[] {
  const list = words(command);
  const out: CommandAction[] = [];
  let part: string[] = [];
  let afterPipe = false;
  const end = (op: string | undefined) => {
    for (const action of actionsOf(part, afterPipe, depth)) out.push(action);
    part = [];
    afterPipe = op === '|';
  };
  for (const w of list) {
    if (w === '&&' || w === '||' || w === ';' || w === '|') end(w);
    else part.push(w);
  }
  end(undefined);
  return out;
}

/**
 * What a command does, in order, each action once (a program, code or script said by its name once per
 * name). Empty when it does nothing worth saying (only `cd` and `echo`, say) or is empty.
 */
export function explainCommand(command: string): CommandAction[] {
  const said = new Set<string>();
  let actions: CommandAction[];
  try {
    actions = readLine(command, 0);
  } catch {
    // Too deep or too long to read (a stack overflow): it runs code, which is all that can be said.
    actions = [{ key: 'code', name: 'shell' }];
  }
  return actions.filter((action) => {
    const id = 'name' in action ? `${action.key}:${action.name}` : action.key;
    if (said.has(id)) return false;
    said.add(id);
    return true;
  });
}

/** The words a language says actions with (`approval` in the locales). */
export interface ExplainWords {
  explainLine: (actions: string[], more: boolean) => string;
  explain: Record<PlainAction, string>;
  explainCode: (language: string) => string;
  explainScript: (name: string) => string;
  explainProgram: (name: string) => string;
}

/**
 * The line an approval card shows above its command: what Harness Relay reads the command to do, in plain
 * words, at most `EXPLAIN_LIMIT` actions. Nothing for a request that is not a command, nor for a command
 * that does nothing worth saying. What the agent's CLI says of the request stays under the command, as
 * the CLI gave it: often a tool's title or a note of Harness Relay's, not the agent's own words.
 */
export function approvalExplanation(part: { kind: string; detail?: string }, words: ExplainWords): string | undefined {
  if (part.kind !== 'command' || !part.detail) return undefined;
  const actions = explainCommand(part.detail);
  if (!actions.length) return undefined;
  const said = actions
    .slice(0, EXPLAIN_LIMIT)
    .map((a) =>
      a.key === 'code'
        ? words.explainCode(a.name)
        : a.key === 'script'
          ? words.explainScript(a.name)
          : a.key === 'program'
            ? words.explainProgram(a.name)
            : words.explain[a.key],
    );
  return words.explainLine(said, actions.length > EXPLAIN_LIMIT);
}

/** Deterministic, zero-latency scope/impact tags for an approval card so non-technical users can scan risk quickly. */
export type ApprovalImpact =
  | { key: 'outside'; tone: 'warn' }
  | { key: 'folder'; tone: 'warn'; path: string }
  | { key: 'network'; tone: 'warn' }
  | { key: 'delete'; tone: 'danger' }
  | { key: 'admin'; tone: 'danger' }
  | { key: 'system'; tone: 'warn' };

const NETWORK_ACTIONS = new Set<PlainAction>(['network', 'remote', 'git-push', 'git-fetch', 'publish', 'github']);
const SYSTEM_ACTIONS = new Set<PlainAction>(['install', 'uninstall', 'permissions', 'docker', 'stop']);

/**
 * Extracts concrete, high-signal impact tags for a pending approval card. Only emitted when the
 * request leaves the sandbox (`outsideSandbox`) or carries a notable destructive/admin action,
 * keeping routine in-sandbox approvals clean.
 */
export function approvalImpacts(part: {
  kind: string;
  detail?: string;
  outsideSandbox?: boolean;
  blockedFolder?: string;
}): ApprovalImpact[] {
  const actions = part.kind === 'command' && part.detail ? explainCommand(part.detail) : [];
  const plain = new Set<PlainAction>();
  for (const a of actions) {
    if (a.key !== 'code' && a.key !== 'program' && a.key !== 'script') plain.add(a.key);
  }
  const hasAdmin = plain.has('admin');
  const hasDelete = plain.has('delete');
  const hasNetwork = [...plain].some((k) => NETWORK_ACTIONS.has(k));
  const hasSystem = [...plain].some((k) => SYSTEM_ACTIONS.has(k));

  if (!part.outsideSandbox && !part.blockedFolder && !hasAdmin && !hasDelete) return [];

  const out: ApprovalImpact[] = [];
  if (part.outsideSandbox) out.push({ key: 'outside', tone: 'warn' });
  if (part.blockedFolder) out.push({ key: 'folder', tone: 'warn', path: part.blockedFolder });
  if (hasAdmin) out.push({ key: 'admin', tone: 'danger' });
  if (hasDelete) out.push({ key: 'delete', tone: 'danger' });
  if (hasNetwork) out.push({ key: 'network', tone: 'warn' });
  if (hasSystem) out.push({ key: 'system', tone: 'warn' });
  return out;
}

/** Short display name for a folder path (its last non-empty path segment). */
export function folderShortName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}
