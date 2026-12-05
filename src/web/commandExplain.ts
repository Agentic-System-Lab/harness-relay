/*
 * What a command an agent asks to run does, in plain words, for an approval card that has nothing else to
 * say of it (the agent's CLI gave no description: Cursor never does). Pure: the command's text in, the
 * actions it takes out, each a key the locales word (`approval.explain`). Not a parser of the shell: a
 * reading of the programs it names, good enough to tell a person what the command is about. The card
 * still shows the command itself, which is what is allowed.
 */

/** One thing a command does, in the order it first does it. `name`: the program, for `program` and `code`. */
export type CommandAction = { key: PlainAction } | { key: 'code' | 'program'; name: string };

/** The actions said without a program's name. */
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
  | 'script'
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

type Key = PlainAction;

/** Programs whose action does not depend on their arguments. */
const PROGRAMS: Record<string, Key> = {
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
  grep: 'search',
  egrep: 'search',
  fgrep: 'search',
  rg: 'search',
  ag: 'search',
  ack: 'search',
  mkdir: 'create',
  touch: 'create',
  ln: 'create',
  mktemp: 'create',
  cp: 'copy',
  rsync: 'copy',
  ditto: 'copy',
  mv: 'move',
  rm: 'delete',
  rmdir: 'delete',
  unlink: 'delete',
  trash: 'delete',
  shred: 'delete',
  tee: 'write',
  truncate: 'write',
  patch: 'write',
  chmod: 'permissions',
  chown: 'permissions',
  chgrp: 'permissions',
  chflags: 'permissions',
  xattr: 'permissions',
  curl: 'network',
  wget: 'network',
  http: 'network',
  nc: 'network',
  ping: 'network',
  dig: 'network',
  nslookup: 'network',
  ssh: 'remote',
  scp: 'remote',
  sftp: 'remote',
  npx: 'package',
  pnpx: 'package',
  bunx: 'package',
  uvx: 'package',
  pipx: 'package',
  make: 'build',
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
  kill: 'stop',
  pkill: 'stop',
  killall: 'stop',
  open: 'open',
  'xdg-open': 'open',
  start: 'open',
  tar: 'archive',
  zip: 'archive',
  unzip: 'archive',
  gzip: 'archive',
  gunzip: 'archive',
  '7z': 'archive',
  ffmpeg: 'media',
  ffprobe: 'media',
  magick: 'media',
  convert: 'media',
  sips: 'media',
  sudo: 'admin',
  doas: 'admin',
  gh: 'github',
};

/** Interpreters that run code: the name the card says, and whether a first argument that is not an option is a file of code. */
const CODE: Record<string, string> = {
  python: 'Python',
  python3: 'Python',
  node: 'Node.js',
  deno: 'Deno',
  bun: 'Bun',
  ruby: 'Ruby',
  perl: 'Perl',
  php: 'PHP',
  bash: 'shell',
  sh: 'shell',
  zsh: 'shell',
  osascript: 'AppleScript',
  powershell: 'PowerShell',
  pwsh: 'PowerShell',
};

/** A project's package managers: installing with them, or running the project's scripts. */
const PROJECT_PACKAGES = new Set(['npm', 'pnpm', 'yarn', 'bun', 'uv', 'poetry', 'composer']);
/** The system's and a language's package managers: installing, removing, or looking at what is installed. */
const SYSTEM_PACKAGES = new Set([
  'pip',
  'pip3',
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
]);
/** Build tools that also install (`go install`, `cargo add`). */
const BUILD_PACKAGES = new Set(['go', 'cargo']);
const INSTALL = new Set(['install', 'i', 'add', 'ci', 'sync', 'get', 'upgrade', 'update', '-S', '-Syu']);
const UNINSTALL = new Set(['uninstall', 'remove', 'rm', 'purge', 'autoremove', '-R', '-Rs']);

/** Programs that only start another: the action is the program they start. */
const WRAPPERS = new Set(['env', 'time', 'timeout', 'nohup', 'nice', 'command', 'exec', 'xargs', 'caffeinate', 'stdbuf', 'gtimeout']);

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
  'source',
  '.',
  'sleep',
  'wait',
  'test',
  '[',
  '[[',
  'exit',
  'trap',
  'local',
  'shift',
  'read',
  'clear',
  'date',
  'whoami',
  'uname',
  'hostname',
  'id',
]);

/** The shell's words before a command (`then rm x`): what follows is the command. */
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!']);
/** The shell's words that start or end a block without running anything themselves (`for f in *`, `done`). */
const LOOP_HEADS = new Set(['for', 'select', 'case', 'esac', 'done', 'fi', 'function']);

const GIT: Record<string, Key> = {
  status: 'git-read',
  log: 'git-read',
  diff: 'git-read',
  show: 'git-read',
  blame: 'git-read',
  'rev-parse': 'git-read',
  'ls-files': 'git-read',
  'ls-tree': 'git-read',
  describe: 'git-read',
  shortlog: 'git-read',
  grep: 'git-read',
  remote: 'git-read',
  config: 'git-read',
  add: 'git-save',
  commit: 'git-save',
  tag: 'git-save',
  init: 'git-save',
  push: 'git-push',
  pull: 'git-fetch',
  fetch: 'git-fetch',
  clone: 'git-fetch',
  checkout: 'git-change',
  switch: 'git-change',
  reset: 'git-change',
  restore: 'git-change',
  stash: 'git-change',
  merge: 'git-change',
  rebase: 'git-change',
  'cherry-pick': 'git-change',
  revert: 'git-change',
  clean: 'git-change',
  rm: 'git-change',
  mv: 'git-change',
  worktree: 'git-change',
  apply: 'git-change',
  am: 'git-change',
  branch: 'git-read',
};

/**
 * The command's text without what is not run as it is written: a here-document's lines (the code it feeds
 * a program, which its line already names), and comments.
 */
function withoutHeredocs(command: string): string {
  const lines = command.split(/\r?\n/);
  const kept: string[] = [];
  let until: { word: string; tabs: boolean } | undefined;
  for (const line of lines) {
    if (until) {
      if ((until.tabs ? line.replace(/^\t+/, '') : line).trim() === until.word) until = undefined;
      continue;
    }
    kept.push(line);
    const doc = /<<(-?)\s*(['"]?)([A-Za-z_][\w-]*)\2/.exec(line);
    if (doc) until = { word: doc[3]!, tabs: doc[1] === '-' };
  }
  return kept.join('\n');
}

/** Words of a command, split on the shell's operators, quotes kept together: `["ls", "-la", "&&", "rm", "x"]`. */
function words(command: string): string[] {
  const out: string[] = [];
  let word = '';
  let quote: string | undefined;
  /** Nesting of `$(` … `)` and back quotes: what they run is a part of the command, read as one. */
  let depth = 0;
  const flush = () => {
    if (word) out.push(word);
    word = '';
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (quote) {
      if (c === quote) quote = undefined;
      // In double quotes a backslash escapes only these (a Windows path keeps its backslashes).
      else if (c === '\\' && quote === '"' && /["\\$`]/.test(command[i + 1] ?? '')) word += command[++i];
      else word += c;
      continue;
    }
    if (c === '\\' && i + 1 < command.length) {
      // A line continued on the next.
      if (command[i + 1] === '\n') i++;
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
      flush();
      out.push(';');
      depth++;
      i++;
      continue;
    }
    if (c === ')' && depth > 0) {
      flush();
      out.push(';');
      depth--;
      continue;
    }
    if (/\s/.test(c)) {
      flush();
      if (c === '\n') out.push(';');
      continue;
    }
    // A group's braces (`{ make; }`) stand alone; in a word they are its own (`${HOME}`, find's `{}`).
    const brace = (c === '{' || c === '}') && !word && /[\s;]|^$/.test(command[i + 1] ?? '');
    if (c === '&' || c === '|' || c === ';' || c === '(' || c === ')' || c === '`' || brace) {
      flush();
      if (c === '|' && command[i + 1] === '|') {
        out.push('||');
        i++;
      } else if (c === '&' && command[i + 1] === '&') {
        out.push('&&');
        i++;
      } else if (c === '&' && command[i + 1] === '>') {
        // `&> file`: both streams to the file, not a background job.
        out.push('>');
        i++;
      } else out.push(c === '|' ? '|' : ';');
      continue;
    }
    if (c === '>' || c === '<') {
      flush();
      let op = c;
      while (command[i + 1] === '>' || command[i + 1] === '<' || command[i + 1] === '&') op += command[++i];
      out.push(op);
      continue;
    }
    word += c;
  }
  flush();
  return out;
}

const program = (word: string) => (word.split(/[\\/]/).pop() ?? word).toLowerCase().replace(/\.exe$/, '');

/** Whether a redirection writes to a file (not only the terminal's streams or nowhere). */
const writesFile = (op: string, target: string | undefined) =>
  /^\d?>>?$/.test(op) && target !== undefined && !/^&?\d$/.test(target) && !/^\/dev\/(null|stdout|stderr)$/.test(target);

/** The actions of one simple command: its words, from a program to the next operator. */
function actionsOf(parts: string[], afterPipe: boolean): CommandAction[] {
  const out: CommandAction[] = [];
  const args: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const w = parts[i]!;
    if (/^\d?[<>]/.test(w) || w === '<<' || w === '<<<') {
      const target = parts[i + 1];
      if (writesFile(w, target)) out.push({ key: 'write' });
      i++;
      continue;
    }
    args.push(w);
  }
  // Variables set for the command, and programs that only start another.
  let at = 0;
  while (at < args.length) {
    const w = args[at]!;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) at++;
    else if (WRAPPERS.has(program(w))) {
      at++;
      // Their own options and values (`timeout 120`, `env -i`).
      while (at < args.length && (args[at]!.startsWith('-') || /^\d+[smhd]?$/.test(args[at]!))) at++;
    } else break;
  }
  const words = args.slice(at);
  const first = words[0];
  if (!first) return out;
  const name = program(first);
  const rest = words.slice(1);
  const sub = rest.find((w) => !w.startsWith('-'));
  if (afterPipe && FILTERS.has(name) && !(name === 'sed' && rest.some((w) => /^-[a-zA-Z]*i/.test(w)))) return out;
  if (SILENT.has(name) || LOOP_HEADS.has(name)) return out;
  // `if test -f x; then rm x; fi`, `for f in *; do ffprobe "$f"; done`: the commands inside.
  if (KEYWORDS.has(name)) return [...actionsOf(rest, false), ...out];
  // `sudo -n apt install x`: as the system's administrator, then what it runs.
  if (PROGRAMS[name] === 'admin') {
    let i = 0;
    while (i < rest.length && rest[i]!.startsWith('-')) i += /^-[ugCDhpRrT]$/.test(rest[i]!) ? 2 : 1;
    return [{ key: 'admin' }, ...actionsOf(rest.slice(i), false), ...out];
  }
  // `find . -delete`, `find . -exec rm {} ;`: what it does with each file it finds.
  if (name === 'find') {
    const exec = rest.findIndex((w) => w === '-exec' || w === '-execdir' || w === '-ok' || w === '-okdir');
    return [
      { key: 'look' },
      ...(rest.includes('-delete') ? [{ key: 'delete' } as const] : []),
      ...(exec >= 0
        ? actionsOf(
            rest.slice(exec + 1).filter((w) => w !== '{}' && w !== '+'),
            false,
          )
        : []),
      ...out,
    ];
  }
  if (name === 'git') {
    // `git -C dir status`: the subcommand after the options and their values.
    let i = 0;
    while (i < rest.length && rest[i]!.startsWith('-')) i += /^-(C|c)$/.test(rest[i]!) || rest[i] === '--git-dir' ? 2 : 1;
    const command = rest[i];
    return [{ key: command ? (GIT[command] ?? 'git-read') : 'git-read' }, ...out];
  }
  if (name === 'sed' || name === 'perl') {
    if (rest.some((w) => /^-[a-zA-Z]*i/.test(w))) return [{ key: 'write' }, ...out];
    if (name === 'sed') return [{ key: 'read' }, ...out];
  }
  // `pacman -S x`: its subcommand is an option.
  const verb = name === 'pacman' ? rest[0] : sub;
  // Publishing reaches other people: said apart from running the project's scripts.
  if (
    (verb === 'publish' && (PROJECT_PACKAGES.has(name) || name === 'cargo')) ||
    (name === 'gem' && verb === 'push') ||
    (name === 'twine' && verb === 'upload')
  )
    return [{ key: 'publish' }, ...out];
  const installs = verb !== undefined && INSTALL.has(verb);
  const removes = verb !== undefined && UNINSTALL.has(verb);
  if (SYSTEM_PACKAGES.has(name)) return [{ key: installs ? 'install' : removes ? 'uninstall' : 'look' }, ...out];
  if (BUILD_PACKAGES.has(name)) return [{ key: installs ? 'install' : 'build' }, ...out];
  if (PROJECT_PACKAGES.has(name)) {
    if (installs || (name === 'uv' && sub === 'pip')) return [{ key: 'install' }, ...out];
    if (removes) return [{ key: 'uninstall' }, ...out];
    if (sub === 'x' || sub === 'exec' || sub === 'dlx') return [{ key: 'package' }, ...out];
    // `bun file.ts` runs the file; `yarn` alone installs.
    if (name === 'bun' && sub && !['run', 'test', 'build'].includes(sub)) return [{ key: 'code', name: CODE.bun! }, ...out];
    if (name === 'yarn' && !sub) return [{ key: 'install' }, ...out];
    return [{ key: 'script' }, ...out];
  }
  const code = CODE[name] ?? (/^python3(\.\d+)?$/.test(name) ? 'Python' : undefined);
  if (code) return [{ key: 'code', name: code }, ...out];
  const key = PROGRAMS[name];
  if (key) return [{ key }, ...out];
  // A script of the project (`./scripts/check.sh`), or any other program: said by its name.
  return [{ key: 'program', name: first.split(/[\\/]/).pop() || first }, ...out];
}

/**
 * What a command does, in order, each action once (a program said by its name once per name). Empty when
 * it does nothing worth saying (only `cd` and `echo`, say) or is empty.
 */
export function explainCommand(command: string): CommandAction[] {
  const list = words(withoutHeredocs(command));
  const out: CommandAction[] = [];
  const said = new Set<string>();
  let part: string[] = [];
  let afterPipe = false;
  const end = (op: string | undefined) => {
    for (const action of actionsOf(part, afterPipe)) {
      const id = 'name' in action ? `${action.key}:${action.name}` : action.key;
      if (!said.has(id)) {
        said.add(id);
        out.push(action);
      }
    }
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

/** The words a language says actions with (`approval` in the locales). */
export interface ExplainWords {
  explainLine: (actions: string[], more: boolean) => string;
  explain: Record<PlainAction, string>;
  explainCode: (language: string) => string;
  explainProgram: (name: string) => string;
}

/**
 * What an approval card says above its command, in plain words: the agent's own description of it when
 * its CLI gave one (other than the command itself: why), and, for a command, what Harness Relay reads it
 * to do (what), at most `EXPLAIN_LIMIT` actions. Both, when there are both: the agent's words are its own
 * account, which the reading checks against what the command really runs. Neither for a command that does
 * nothing worth saying and that the agent said nothing of.
 */
export function approvalExplanation(
  part: { kind: string; detail?: string; reason?: string },
  words: ExplainWords,
): { agent?: string; relay?: string } {
  const reason = part.reason?.trim();
  const agent = reason && reason !== part.detail?.trim() ? reason : undefined;
  const actions = part.kind === 'command' && part.detail ? explainCommand(part.detail) : [];
  const said = actions
    .slice(0, EXPLAIN_LIMIT)
    .map((a) => (a.key === 'code' ? words.explainCode(a.name) : a.key === 'program' ? words.explainProgram(a.name) : words.explain[a.key]));
  return {
    ...(agent ? { agent } : {}),
    ...(said.length ? { relay: words.explainLine(said, actions.length > EXPLAIN_LIMIT) } : {}),
  };
}
