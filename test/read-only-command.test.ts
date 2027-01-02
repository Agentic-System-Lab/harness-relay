import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Permission } from '../src/shared/types';
import { allowReadOnlyCommand, extractCommandCwd, isReadOnlyCommand } from '../src/server/readOnlyCommand';
import { acpPermissionDecision } from '../src/server/agents/acpTurn';
import { antigravityPermissionDecision } from '../src/server/agents/antigravity';
import { claudeAutoAllowsReadOnly } from '../src/server/agents/claude';
import { copilotPermissionDecision } from '../src/server/agents/copilot';
import { gooseCallInfo } from '../src/server/agents/goose';
import { grokPermissionDecision } from '../src/server/agents/grok';
import { musePermissionDecision } from '../src/server/agents/muse';
import { openhandsCallInfo, openhandsDecide } from '../src/server/agents/openhands';
import { piDecide } from '../src/server/agents/pi';
import { withLang } from '../src/server/i18n';

describe('isReadOnlyCommand', () => {
  it.each([
    ['cat src/index.ts', true],
    ['head -n 50 README.md', true],
    ['tail -n 20 src/app.ts', true],
    ['ls -la src', true],
    ['rg -n foo src | head -n 20 | wc -l', true],
    ['find src -name "*.ts" -type f', true],
    ["sed -n '1,50p' src/app.ts", true],
    ["sed -n '1,50p;80,120p' src/app.ts", true],
    ["sed -n '10p' src/app.ts", true],
    ["sed -n '20,$p' src/app.ts", true],
    ["sed -n '1,5p' -- -weird.ts", true],
    ['cat src/a.ts | sed -n "1,10p"', true],
    // Additional pure read-only search commands/flags & long chains (`rg -a/-b/-p`, `fd`/`fdfind`, `test -f/-d`, `rev`/`fold`/`paste`/`comm`).
    ['rg -a -b -n foo src | head -n 20', true],
    ['rg -p -n foo src | sort | uniq -c | head -n 10', true],
    ['fd -e ts -t f pattern src | sort | head -n 30', true],
    ['fdfind -H -d 3 pattern src | wc -l', true],
    ['test -f package.json && cat package.json', true],
    ['test ! -d dist || ls -la dist', true],
    ['cat src/a.ts | fold -w 80 | rev | head -n 10', true],
    ['paste -d , src/a.ts src/b.ts | comm -12 src/a.ts src/b.ts || true', true],
    [
      'rg -n "foo|bar" src 2>/dev/null | grep -v test | sort | uniq -c | head -n 20 && find src -maxdepth 3 -name "*.ts" ! -name "*.test.ts" | sort | head -n 30 && wc -l src/app.ts || true',
      true,
    ],
    // Dangerous `fd` and `test` forms and network fetch commands remain rejected.
    ['fd -x rm {} src', false],
    ['fd -X rm src', false],
    ['fd --exec cat {} src', false],
    ['fd --exec-batch cat src', false],
    ['fd -l src', false],
    ['fd --list-details src', false],
    ['fd --search-path /etc pattern', false],
    ['fd --base-directory /etc pattern', false],
    ['fd --ignore-file /etc/passwd pattern', false],
    ['test -f a.ts -a -f b.ts', false],
    ['test -f -', false],
    ['test a = b', false],
    ['test -f', false],
    ['curl -s https://example.com', false],
    ['wget -qO- https://example.com', false],
    ['curl -s https://example.com | head -n 20', false],
    // Harmless POSIX /dev/null discard and 2>&1 stderr merge redirections are allowed.
    ['ls server/src 2>/dev/null | head -100', true],
    ['ls server/src 2> /dev/null | head -100', true],
    ['ls server/src 2>>/dev/null', true],
    ['cat src/a.ts >/dev/null', true],
    ['cat src/a.ts 1>/dev/null', true],
    ['rg -n foo src 2>&1 | head -n 20', true],
    ['ls src >/dev/null 2>&1', true],
    ['2>/dev/null ls src', true],
    [
      "cd /home/user/repo && ls && ls server/src 2>/dev/null | head -100; find . -path ./node_modules -prune -o -path ./data -prune -o \\( -name 'a.ts' -o -name 'b.ts' \\) -print",
      true,
    ],
    // Malformed, non-POSIX (`&>`), redirection-only, or file-writing redirections remain rejected.
    ['ls src &>/dev/null', false],
    ['ls src &>>/dev/null', false],
    ['ls 2>/dev/nullfoo', false],
    ['ls 2>/dev/null/bar', false],
    ['ls 2>&10', false],
    ['ls 2>&1>out.txt', false],
    ['ls 2>/tmp/out.txt', false],
    ['ls &>/tmp/out.txt', false],
    ['cat < /dev/null', false],
    ['ls 2>/dev/null &', false],
    ['ls & >/dev/null', false],
    ['2>/dev/null', false],
    ['ls && 2>/dev/null; cat src/a.ts', false],
    ['ls && 2>/dev/null || cat src/a.ts', false],
    ['ls && 2>/dev/null\ncat src/a.ts', false],
    ['cat src/a.ts |& head -n 10', false],
    // Explicit single-target `cd` is allowed; bare `cd`, `cd -`, `cd -- -`, trailing args (`cd . -P` in zsh), and unknown flags are rejected.
    ['cd /tmp && ls', true],
    ['cd ./src && cat app.ts', true],
    ['cd -P /tmp && ls', true],
    ['cd -- /tmp && ls', true],
    ['cd src && ls', true],
    ['cd', false],
    ['cd -', false],
    ['cd -- -', false],
    ['cd . -P', false],
    ['cd src --', false],
    ['cd a b', false],
    ['cd -z src', false],
    // `tr` and single-input `uniq` are allowed; any 2nd arg to `uniq` (even `-c`/`--` on BSD/POSIX) is rejected.
    ['rg -n foo src | sort | uniq -c', true],
    ['uniq -ic src/app.ts', true],
    ['cat src/app.ts | tr a-z A-Z', true],
    ['uniq src/a.ts src/out.ts', false],
    ['uniq -c src/a.ts src/out.ts', false],
    ['uniq -- src/a.ts src/out.ts', false],
    ['echo pwned | uniq - -c', false],
    ['echo pwned | uniq - --', false],
    ['uniq src/a.ts -c', false],
    // Dangerous sed forms are always rejected.
    ["sed -i 's/a/b/' src/app.ts", false],
    ["sed -n '1e rm -rf /' src/app.ts", false],
    ["sed -n '1w pwned.txt' src/app.ts", false],
    ["sed -n '1,5p;6q' src/app.ts", false],
    ["sed -n '1p' -i src/app.ts", false],
    ["sed '1,5p' src/app.ts", false],
    ["sed -n -e '1p' src/app.ts", false],
    // Double-quoted non-POSIX backslash escapes (`"\--"`) never bypass `--` option parsing (HIGH-1).
    ['rg "\\--" --pre=sh src', false],
    ['sort "\\--" -o /tmp/pwned.txt', false],
    ["sed -n '1p' \"\\--\" -e '1e id' src/app.ts", false],
    ['sed -n \'1p\' "\\--" -i src/app.ts', false],
    ['grep "\\--" --file=/etc/passwd src/app.ts', false],
    // Non-POSIX whitespace never splits words differently from bash (HIGH-2).
    ['rg -g x\u00a0-- --pre=sh src', false],
    ['sort -t ,\u00a0-- -o /tmp/pwned.txt', false],
    ['grep -A 1\u00a0-- --file=/etc/passwd src/app.ts', false],
    ['cat\rsrc/app.ts', false],
    ['cat\vsrc/app.ts', false],
    ['cat\fsrc/app.ts', false],
    ['cat\u2028src/app.ts', false],
    ['cat\u2029src/app.ts', false],
    // Zsh `=cmd` expansion on macOS is rejected (LOW-1).
    ['cat =ls', false],
    ['ls; cat =sh', false],
    // Platform-ambiguous short value flags (BSD vs GNU) are rejected (HIGH-5).
    ['ls -I /etc', false],
    ['ls -w /etc', false],
    ['ls -D /etc', false],
    ['od -w /etc/passwd', false],
    // git is intentionally excluded: .git/config can run fsmonitor/diff drivers/aliases.
    ['git status', false],
    ['git diff', false],
    ['git log -n 5', false],
    // Non-read-only or compound mutations are always rejected.
    ['touch x.txt', false],
    ['rm -rf dist', false],
    ['npm test', false],
    ['cat a.ts > b.ts', false],
    ['cat a.ts && touch b.ts', false],
    ['cat a.ts | sh', false],
    ['cat $(whoami)', false],
    ['cat `whoami`', false],
    ['cat ~/secret', false],
    ['sh -c "cat a.ts"', false],
    ['sudo cat a.ts', false],
    ['PATH=. cat a.ts', false],
  ])('%s → %s', (line, expected) => {
    expect(isReadOnlyCommand(line)).toBe(expected);
  });
});

describe('extractCommandCwd', () => {
  it('reads per-command cwd overrides and fails closed on invalid or conflicting values', () => {
    expect(extractCommandCwd(undefined)).toBeUndefined();
    expect(extractCommandCwd({ CommandLine: 'cat a.ts' })).toBeUndefined();
    expect(extractCommandCwd({ Cwd: '/work/src' })).toBe('/work/src');
    expect(extractCommandCwd({ cwd: 'src' })).toBe('src');
    expect(extractCommandCwd({ working_directory: '/work/a' })).toBe('/work/a');
    expect(extractCommandCwd({ Cwd: '/work/a', cwd: '/work/a' })).toBe('/work/a');
    expect(extractCommandCwd({ Cwd: '/work/a', cwd: '/work/b' })).toBeNull();
    expect(extractCommandCwd({ cwd: '' })).toBeNull();
    expect(extractCommandCwd({ cwd: 123 as unknown })).toBeNull();
  });
});

describe('allowReadOnlyCommand unsandboxed containment', () => {
  let root: string;
  let work: string;
  let src: string;
  let extra: string;
  let outside: string;
  let protectedDirInWork: string;
  let protectedInWork: string;
  let protectedOutside: string;

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-ro-cmd-')));
    work = join(root, 'work');
    src = join(work, 'src');
    extra = join(root, 'extra');
    outside = join(root, 'outside');
    protectedDirInWork = join(work, 'data');
    protectedInWork = join(protectedDirInWork, 'relay.db');
    protectedOutside = join(root, 'browser-profile');

    mkdirSync(src, { recursive: true });
    mkdirSync(protectedDirInWork, { recursive: true });
    mkdirSync(extra, { recursive: true });
    mkdirSync(outside, { recursive: true });
    mkdirSync(protectedOutside, { recursive: true });

    writeFileSync(join(src, 'app.ts'), 'export const x = 1;\n');
    writeFileSync(join(src, 'data.json'), '{"name":"demo"}\n');
    writeFileSync(join(work, 'README.md'), '# Demo\n');
    writeFileSync(join(extra, 'lib.ts'), 'export const y = 2;\n');
    writeFileSync(join(outside, 'secret.txt'), 'top-secret\n');
    writeFileSync(protectedInWork, 'sqlite\n');
    writeFileSync(join(protectedDirInWork, '..secret'), 'dotdot-secret\n');
    writeFileSync(join(protectedOutside, 'Cookies'), 'cookie\n');

    if (process.platform !== 'win32') {
      symlinkSync(join(src, 'app.ts'), join(work, 'link-inside.ts'));
      symlinkSync(join(outside, 'secret.txt'), join(work, 'link-outside.txt'));
      symlinkSync(outside, join(work, 'link-outside-dir'));
      symlinkSync(join(outside, 'does-not-exist.txt'), join(work, 'link-dangling.txt'));
      symlinkSync(outside, join(src, 'nested-outside-link'));
      symlinkSync(join(outside, 'secret.txt'), join(src, 'nested-outside-file.txt'));
    }
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const check = (command: string, overrides: Partial<Parameters<typeof allowReadOnlyCommand>[0]> = {}): boolean =>
    allowReadOnlyCommand({
      command,
      sandboxed: false,
      shell: 'posix',
      cwd: work,
      readRoots: [extra],
      protectedPaths: [protectedInWork, protectedOutside],
      platform: 'linux',
      ...overrides,
    });

  /** Single-quote a path for POSIX shell syntax so Windows backslashes (and spaces) stay literal. */
  const shQuote = (p: string) => `'${p.replace(/'/g, "'\\''")}'`;

  it('allows workspace-contained file reads and searches when unsandboxed', () => {
    expect(check('cat README.md')).toBe(true);
    expect(check('cat src/app.ts')).toBe(true);
    expect(check(`cat ${shQuote(join(extra, 'lib.ts'))}`)).toBe(true);
    expect(check('head -n 20 src/app.ts | wc -l')).toBe(true);
    expect(check("sed -n '1,10p' src/app.ts")).toBe(true);
    expect(check('rg -n export src')).toBe(true);
    expect(check('rg -e export src')).toBe(true);
    expect(check('rg --files src')).toBe(true);
    expect(check('grep -n export src/app.ts')).toBe(true);
    expect(check('cat src/app.ts | grep export')).toBe(true);
    expect(check('find src -name "*.ts" -type f')).toBe(true);
    expect(check('ls -la src')).toBe(true);
    expect(check('ls')).toBe(true);
    expect(check('tree -L 2 src')).toBe(true);
    expect(check('du -sh src')).toBe(true);
    expect(check('diff -u src/app.ts src/data.json')).toBe(true);
    expect(check('pwd')).toBe(true);
    expect(check('echo hello')).toBe(true);
    expect(check('cat src/nonexistent.ts')).toBe(true);
  });

  it('blocks escapes outside readable roots, protected paths, ..-prefixed names in protected dirs, and recursive traversal over protected subtrees', () => {
    expect(check(`cat ${shQuote(join(outside, 'secret.txt'))}`)).toBe(false);
    expect(check('cat ../outside/secret.txt')).toBe(false);
    expect(check('cat /etc/passwd')).toBe(false);
    expect(check('ls /etc')).toBe(false);
    expect(check('cat data/relay.db')).toBe(false);
    expect(check(`cat ${shQuote(protectedInWork)}`)).toBe(false);
    expect(check(`cat ${shQuote(join(protectedOutside, 'Cookies'))}`)).toBe(false);
    // `..`-prefixed filenames inside a protected directory must stay blocked (MEDIUM-6).
    expect(check('cat data/..secret', { protectedPaths: [protectedDirInWork] })).toBe(false);
    // Recursive readers over `.` would traverse `data/relay.db`, which is protected.
    expect(check('rg -n sqlite .')).toBe(false);
    expect(check('rg -n sqlite')).toBe(false);
    expect(check('find . -type f')).toBe(false);
    expect(check('find')).toBe(false);
    expect(check('tree .')).toBe(false);
    expect(check('du -sh .')).toBe(false);
    expect(check('ls -R .')).toBe(false);
    // macOS case-insensitive protection check.
    expect(check('cat DATA/RELAY.DB', { platform: 'darwin' })).toBe(false);
  });

  it.skipIf(process.platform === 'win32')(
    'blocks symlink escapes, diff directory operands, and symlink-following flags when unsandboxed',
    () => {
      expect(check('cat link-inside.ts')).toBe(true);
      expect(check('cat link-outside.txt')).toBe(false);
      expect(check('cat link-dangling.txt')).toBe(false);
      expect(check('ls link-outside-dir')).toBe(false);
      expect(check('ls link-outside-dir/')).toBe(false);
      expect(check('rg -n secret link-outside-dir')).toBe(false);
      expect(check('cat src/nested-outside-link/secret.txt')).toBe(false);
      // `diff` on directory operands dereferences symlinked children by default (HIGH-6).
      expect(check('diff src src')).toBe(false);
      expect(check('diff README.md src')).toBe(false);
      // Without symlink-following flags, rg/find/tree/du stay within src; with them they are rejected.
      expect(check('rg -L -n secret src')).toBe(false);
      expect(check('rg --follow -n secret src')).toBe(false);
      expect(check('find -L src -type f')).toBe(false);
      expect(check('find src -follow')).toBe(false);
      expect(check('find src -xtype f')).toBe(false);
      expect(check('tree -l src')).toBe(false);
      expect(check('ls -L src')).toBe(false);
      expect(check('du -L src')).toBe(false);
      expect(check('grep -r secret src')).toBe(false);
      expect(check('grep -R secret src')).toBe(false);
      expect(check('grep -d recurse secret src')).toBe(false);
      expect(check('grep --directories=recurse secret src')).toBe(false);
      expect(check('grep -D skip secret src/app.ts')).toBe(false);
    },
  );

  it('blocks jq, indirect file-reading options, BSD/GNU-ambiguous flags, and bad commandCwd overrides when unsandboxed', () => {
    // jq is disallowed unsandboxed (filter `import`/`include`/`modulemeta`/`env`, HIGH-3) but allowed sandboxed.
    expect(check('jq -r .name src/data.json')).toBe(false);
    expect(check('jq -n \'import "auth" as $a {search: "/etc"}; $a\'')).toBe(false);
    expect(check("jq -n 'env'")).toBe(false);
    expect(check('jq -r .name src/data.json', { sandboxed: true })).toBe(true);
    // Indirect file-reading and ambiguous options (HIGH-4, HIGH-5).
    expect(check('wc --files0-from=src/app.ts')).toBe(false);
    expect(check('file -f src/app.ts')).toBe(false);
    expect(check('stat -f /etc/passwd')).toBe(false);
    expect(check('hexdump -f /etc/hosts src/app.ts')).toBe(false);
    expect(check('rg -f src/app.ts src')).toBe(false);
    expect(check('rg --ignore-file=src/app.ts src')).toBe(false);
    expect(check('fd -L pattern src')).toBe(false);
    expect(check('fd --follow pattern src')).toBe(false);
    expect(check('fd pattern ../outside')).toBe(false);
    expect(check('fd pattern data')).toBe(false);
    expect(check('fd -e ts pattern src')).toBe(true);
    expect(check('test -f src/app.ts')).toBe(true);
    expect(check('test -f ../outside/secret.txt')).toBe(false);
    expect(check('test -f data/relay.db')).toBe(false);
    expect(check('grep -f src/app.ts src/app.ts')).toBe(false);
    expect(check('sha256sum -c src/app.ts')).toBe(false);
    expect(check('shasum -c src/app.ts')).toBe(false);
    expect(check('md5sum --check src/app.ts')).toBe(false);
    expect(check('diff -r src src')).toBe(false);
    expect(check('diff -X src/app.ts src/app.ts src/data.json')).toBe(false);
    expect(check('find src -samefile /etc/passwd')).toBe(false);
    expect(check('find src -newer /etc/passwd')).toBe(false);
    expect(check('realpath --relative-to=/etc src/app.ts')).toBe(false);
    // Per-command cwd override: valid existing directory vs escape / tilde / non-existent (MEDIUM-1).
    expect(check('cat app.ts', { commandCwd: 'src' })).toBe(true);
    expect(check('cat secret.txt', { commandCwd: '../outside' })).toBe(false);
    expect(check('cat id_rsa', { commandCwd: '~/.ssh' })).toBe(false);
    expect(check('cat id_rsa', { commandCwd: '~' })).toBe(false);
    expect(check('cat app.ts', { commandCwd: 'src/does-not-exist' })).toBe(false);
    expect(check('cat app.ts', { commandCwd: 'src/app.ts' })).toBe(false);
    expect(check('cat app.ts', { commandCwd: null })).toBe(false);
  });

  it('tracks chained cd, /dev/null redirections, and uniq safely when unsandboxed', () => {
    // Valid workspace-contained `cd` + harmless redirections.
    expect(check(`cd ${shQuote(src)} && cat app.ts`)).toBe(true);
    expect(check('cd ./src && cat app.ts')).toBe(true);
    expect(check(`cd ${shQuote(src)} && ls 2>/dev/null | head -100`)).toBe(true);
    expect(check(`cd ${shQuote(src)} && find . -type f 2>/dev/null`)).toBe(true);
    expect(check(`cd ${shQuote(src)} && rg -n export . 2>&1 | sort | uniq -c`)).toBe(true);
    expect(check('uniq -c src/app.ts')).toBe(true);
    expect(check('cat src/app.ts | tr a-z A-Z')).toBe(true);

    // Escapes and protected paths via `cd`, `CDPATH`-eligible bare names, symlinks, and control operators.
    expect(check(`cd ${shQuote(outside)} && cat secret.txt`)).toBe(false);
    expect(check('cd ../outside && cat secret.txt')).toBe(false);
    expect(check(`cd ${shQuote(src)} && cat ../data/relay.db`)).toBe(false);
    expect(check(`cd ${shQuote(src)} && cat ../../outside/secret.txt`)).toBe(false);
    expect(check(`cd ${shQuote(join(work, 'does-not-exist'))} && ls`)).toBe(false);
    expect(check(`cd ${shQuote(join(src, 'app.ts'))} && ls`)).toBe(false);
    // Bare relative `cd src` is rejected unsandboxed (CDPATH safety) but allowed sandboxed.
    expect(check('cd src && cat app.ts')).toBe(false);
    expect(check('cd src && cat app.ts', { sandboxed: true })).toBe(true);
    // Pipeline subshell does not change outer cwd; `;` and `||` keep fallback cwds enclosing `data/relay.db`.
    expect(check(`cd ${shQuote(src)} | cat ../outside/secret.txt`)).toBe(false);
    expect(check(`cd ${shQuote(src)}; find . -type f`)).toBe(false);
    expect(check(`cd ${shQuote(src)} && cat app.ts || find . -type f`)).toBe(false);
    // `cd A || cd B && cmd`: if `cd A` succeeded, `cmd` runs in A (`data/relay.db` must be caught).
    expect(check(`cd ${shQuote(protectedDirInWork)} || cd ${shQuote(src)} && cat relay.db`)).toBe(false);
    // Harmless redirections never hide unsafe operands, drop barriers, or allow non-POSIX `&>`.
    expect(check('cat /etc/passwd >/dev/null')).toBe(false);
    expect(check('cat data/relay.db 2>/dev/null')).toBe(false);
    expect(check('ls ./nonexistent && cd ./src && 2>/dev/null; cat ../outside/secret.txt')).toBe(false);
    expect(check('ls ./nonexistent && cd ./src && 2>/dev/null\ncat ../outside/secret.txt')).toBe(false);
    expect(check('ls ./nonexistent && cd ./src && 2>/dev/null || cat data/relay.db')).toBe(false);
    expect(check('cd ./src &>/dev/null && cat ../outside/secret.txt')).toBe(false);
    // zsh/ksh last-stage pipeline `cd` runs in the current shell: must still catch protected paths.
    expect(check('echo hi | cd ./data && cat relay.db')).toBe(false);
    // Pipe followed by newline (`|\n` / `|\n\n`) is still a pipeline continuation: `cd` in bash runs in a subshell.
    const nestedDir = join(src, 'a', 'b');
    mkdirSync(nestedDir, { recursive: true });
    expect(check('echo hi |\ncd ./src/a/b && cat ../outside/secret.txt')).toBe(false);
    expect(check('echo hi |\n\ncd ./src/a/b && cat ../outside/secret.txt')).toBe(false);
    expect(check('uniq /etc/passwd')).toBe(false);
    expect(check('uniq data/relay.db')).toBe(false);
    if (process.platform !== 'win32') {
      expect(check('cd ./link-outside-dir && cat secret.txt')).toBe(false);
      // Logical vs physical symlink state-splitting regression test (`cd ./link1 && cd .. && cd ./otherlink && cd -P ..`).
      const deepDir = join(work, 'deep', 'dir');
      const aDir = join(work, 'a');
      const abDir = join(aDir, 'b');
      const protectedSecret = join(aDir, 'secret.db');
      mkdirSync(deepDir, { recursive: true });
      mkdirSync(abDir, { recursive: true });
      writeFileSync(protectedSecret, 'db-secret\n');
      symlinkSync(deepDir, join(work, 'link1'));
      symlinkSync(abDir, join(work, 'otherlink'));
      expect(
        check('cd ./link1 && cd .. && cd ./otherlink && cd -P .. && cat secret.db', {
          protectedPaths: [protectedInWork, protectedOutside, protectedSecret],
        }),
      ).toBe(false);
    }
  });

  it('never auto-allows sandbox escapes, network checks, PowerShell, or Windows', () => {
    expect(check('cat README.md', { sandboxed: true, outsideSandbox: true })).toBe(false);
    expect(check('cat README.md', { sandboxed: true, network: true })).toBe(false);
    expect(check('cat README.md', { sandboxed: true, shell: 'other' })).toBe(false);
    expect(check('cat README.md', { sandboxed: true, platform: 'win32' })).toBe(false);
    expect(check('cat README.md', { sandboxed: false, platform: 'win32' })).toBe(false);
  });
});

describe('table-driven CLI entry-point matrix (read-only, edit / Approve for me)', () => {
  let root: string;
  let work: string;
  let outside: string;

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-ro-matrix-')));
    work = join(root, 'work');
    outside = join(root, 'outside');
    mkdirSync(work, { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(work, 'a.txt'), 'ok\n');
    writeFileSync(join(outside, 'secret.txt'), 'secret\n');
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const decideFor = async (
    cli: string,
    permission: Permission,
    command: string,
    opts: { outsideSandbox?: boolean; network?: boolean } = {},
  ): Promise<boolean> => {
    switch (cli) {
      case 'claude':
        return claudeAutoAllowsReadOnly(
          'Bash',
          { command },
          {
            outsideSandbox: Boolean(opts.outsideSandbox),
            sandboxed: true,
            cwd: work,
            protectedPaths: [outside],
            platform: 'linux',
          },
        );
      case 'antigravity':
        return (
          antigravityPermissionDecision(
            permission,
            { name: 'run_command', kind: 'execute', title: command, rawInput: { CommandLine: command } },
            work,
            [],
            [outside],
            undefined,
            [],
            undefined,
            'linux',
          ).run === 'allow'
        );
      case 'grok':
        return withLang('en', () => grokPermissionDecision(permission, { kind: 'execute', rawInput: { command } }, 'linux')).allow;
      case 'copilot':
        return (
          copilotPermissionDecision(
            permission,
            { kind: 'execute', title: command, rawInput: { command } },
            work,
            [],
            [outside],
            undefined,
            'linux',
          ).run === 'allow'
        );
      case 'muse':
        return (
          musePermissionDecision(
            permission,
            { name: 'bash', kind: 'execute', title: `bash ${command}`, rawInput: { command }, ...(opts.network ? { network: true } : {}) },
            work,
            [],
            [outside],
            'linux',
          ).run === 'allow'
        );
      case 'opencode':
      case 'cline':
        return withLang('en', () => acpPermissionDecision(permission, { kind: 'execute', title: command, command }, cli, 'linux')).allow;
      case 'goose': {
        const described = gooseCallInfo({ kind: 'other', title: `shell · ${command}`, rawInput: { command } }, undefined, 'linux');
        return withLang('en', () =>
          acpPermissionDecision(
            permission,
            { kind: described.kind ?? 'execute', title: command, ...(described.command ? { command: described.command } : {}) },
            'Goose',
            'linux',
          ),
        ).allow;
      }
      case 'openhands': {
        const res = withLang('en', () => openhandsDecide(permission, { kind: 'execute', title: command, command }, 'linux'));
        return res === undefined || res.allow;
      }
      case 'pi': {
        const res = await withLang('en', () => piDecide({ permission }, { toolName: 'bash', input: { command } }));
        return res.allow;
      }
      default:
        throw new Error(`Unknown CLI: ${cli}`);
    }
  };

  const ALL_CLIS = ['claude', 'antigravity', 'grok', 'copilot', 'muse', 'opencode', 'goose', 'cline', 'openhands', 'pi'] as const;

  it.each(ALL_CLIS)(
    '%s: auto-allows pure file-reading commands in read-only and edit (Approve for me), gates non-read commands in read-only',
    async (cli) => {
      if (cli === 'pi' && process.platform === 'win32') return;
      for (const cmd of [
        'cat a.txt',
        "sed -n '1,5p' a.txt",
        "sed -n '1,2p;3,5p' a.txt",
        'ls -la',
        'head -n 5 a.txt | wc -l',
        'test -f a.txt && rg -a -n ok a.txt 2>/dev/null | sort | uniq -c | head -n 5 || true',
      ]) {
        expect(await decideFor(cli, 'read-only', cmd), `${cli} read-only ${cmd}`).toBe(true);
        expect(await decideFor(cli, 'edit', cmd), `${cli} edit ${cmd}`).toBe(true);
      }
      for (const cmd of [
        'touch b.txt',
        'npm test',
        'git status',
        'cat a.txt > b.txt',
        'rm a.txt',
        'curl -s https://example.com',
        'wget -qO- https://example.com',
      ]) {
        expect(await decideFor(cli, 'read-only', cmd), `${cli} read-only ${cmd}`).toBe(false);
      }
      if (cli === 'antigravity') {
        const outsideCmd = `cat '${join(outside, 'secret.txt').replace(/'/g, "'\\''")}'`;
        expect(await decideFor(cli, 'read-only', outsideCmd), `${cli} read-only outside`).toBe(false);
        expect(await decideFor(cli, 'edit', outsideCmd), `${cli} edit outside`).toBe(false);
        expect(await decideFor(cli, 'edit', 'npm test'), `${cli} edit npm test`).toBe(false);
      }
      if (cli === 'claude') {
        expect(await decideFor(cli, 'read-only', 'cat a.txt', { outsideSandbox: true })).toBe(false);
        expect(await decideFor(cli, 'edit', 'cat a.txt', { outsideSandbox: true })).toBe(false);
      }
      if (cli === 'muse') {
        expect(await decideFor(cli, 'read-only', 'cat a.txt', { network: true })).toBe(false);
      }
    },
  );

  it('enforces adapter-specific hardening (toolless, non-execute tools, conflicting Antigravity keys, Muse monitor, OpenHands is_input, Goose win32)', () => {
    // Claude toolless never auto-allows.
    expect(
      claudeAutoAllowsReadOnly(
        'Bash',
        { command: 'cat a.txt' },
        { outsideSandbox: false, sandboxed: true, cwd: work, platform: 'linux', toolless: true },
      ),
    ).toBe(false);
    // Antigravity fails closed on conflicting CommandLine vs command keys.
    expect(
      antigravityPermissionDecision(
        'read-only',
        { name: 'run_command', kind: 'execute', rawInput: { CommandLine: 'ls', command: 'rm -rf .' } },
        work,
        [],
        [outside],
        undefined,
        [],
        undefined,
        'linux',
      ).run,
    ).toBe('ask');
    // Grok and acpTurn never auto-allow non-execute tools carrying rawInput.command.
    expect(withLang('en', () => grokPermissionDecision('read-only', { kind: 'other', rawInput: { command: 'true' } }, 'linux')).allow).toBe(
      false,
    );
    expect(withLang('en', () => grokPermissionDecision('read-only', { kind: 'edit', rawInput: { command: 'true' } }, 'linux')).allow).toBe(
      false,
    );
    expect(
      withLang('en', () => acpPermissionDecision('read-only', { kind: 'other', title: 'mcp', command: 'ls' }, 'OpenCode', 'linux')).allow,
    ).toBe(false);
    // Muse only allowlists `bash`, never `bash_input` or `monitor`.
    expect(
      musePermissionDecision('read-only', { name: 'monitor', kind: 'execute', rawInput: { command: 'ls' } }, work, [], [outside], 'linux')
        .run,
    ).toBe('ask');
    expect(
      musePermissionDecision(
        'read-only',
        { name: 'bash_input', kind: 'execute', rawInput: { command: 'ls' } },
        work,
        [],
        [outside],
        'linux',
      ).run,
    ).toBe('ask');
    // OpenHands TerminalAction with is_input: true sends stdin to a running terminal, never auto-allowed in read-only.
    const inputInfo = openhandsCallInfo({ rawInput: { kind: 'TerminalAction', command: 'ls', is_input: true } });
    expect(inputInfo.kind).toBe('other');
    expect(withLang('en', () => openhandsDecide('read-only', { title: 'terminal', ...inputInfo }))?.allow).toBe(false);
    // Goose on Windows fails closed via allowReadOnlyCommand.
    expect(gooseCallInfo({ kind: 'other', title: 'shell · ls', rawInput: { command: 'ls' } }, undefined, 'win32')).toEqual({
      tool: 'shell',
      kind: 'execute',
      command: 'ls',
    });
  });
});
