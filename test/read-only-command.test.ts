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
import { cursorPermissionDecision } from '../src/server/agents/cursor';
import { gooseCallInfo } from '../src/server/agents/goose';
import { grokPermissionDecision } from '../src/server/agents/grok';
import { musePermissionDecision } from '../src/server/agents/muse';
import { openhandsDecide } from '../src/server/agents/openhands';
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
    ["sed -n '10p' src/app.ts", true],
    ["sed -n '20,$p' src/app.ts", true],
    ["sed -n '1,5p' -- -weird.ts", true],
    ['cat src/a.ts | sed -n "1,10p"', true],
    // Dangerous sed forms are always rejected.
    ["sed -i 's/a/b/' src/app.ts", false],
    ["sed -n '1e rm -rf /' src/app.ts", false],
    ["sed -n '1w pwned.txt' src/app.ts", false],
    ["sed -n '1,5p;6q' src/app.ts", false],
    ["sed -n '1p' -i src/app.ts", false],
    ["sed '1,5p' src/app.ts", false],
    ["sed -n -e '1p' src/app.ts", false],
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
  let protectedInWork: string;
  let protectedOutside: string;

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-ro-cmd-')));
    work = join(root, 'work');
    src = join(work, 'src');
    extra = join(root, 'extra');
    outside = join(root, 'outside');
    protectedInWork = join(work, 'data', 'relay.db');
    protectedOutside = join(root, 'browser-profile');

    mkdirSync(src, { recursive: true });
    mkdirSync(join(work, 'data'), { recursive: true });
    mkdirSync(extra, { recursive: true });
    mkdirSync(outside, { recursive: true });
    mkdirSync(protectedOutside, { recursive: true });

    writeFileSync(join(src, 'app.ts'), 'export const x = 1;\n');
    writeFileSync(join(src, 'data.json'), '{"name":"demo"}\n');
    writeFileSync(join(work, 'README.md'), '# Demo\n');
    writeFileSync(join(extra, 'lib.ts'), 'export const y = 2;\n');
    writeFileSync(join(outside, 'secret.txt'), 'top-secret\n');
    writeFileSync(protectedInWork, 'sqlite\n');
    writeFileSync(join(protectedOutside, 'Cookies'), 'cookie\n');

    if (process.platform !== 'win32') {
      symlinkSync(join(src, 'app.ts'), join(work, 'link-inside.ts'));
      symlinkSync(join(outside, 'secret.txt'), join(work, 'link-outside.txt'));
      symlinkSync(outside, join(work, 'link-outside-dir'));
      symlinkSync(join(outside, 'does-not-exist.txt'), join(work, 'link-dangling.txt'));
      symlinkSync(outside, join(src, 'nested-outside-link'));
    }
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const check = (command: string, overrides: Partial<Parameters<typeof allowReadOnlyCommand>[0]> = {}): boolean =>
    allowReadOnlyCommand({
      command,
      permission: 'read-only',
      sandboxed: false,
      shell: 'posix',
      cwd: work,
      readRoots: [extra],
      protectedPaths: [protectedInWork, protectedOutside],
      platform: 'linux',
      ...overrides,
    });

  it('allows workspace-contained file reads and searches when unsandboxed', () => {
    expect(check('cat README.md')).toBe(true);
    expect(check('cat src/app.ts')).toBe(true);
    expect(check(`cat ${join(extra, 'lib.ts')}`)).toBe(true);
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
    expect(check('jq -r .name src/data.json')).toBe(true);
    expect(check('cat src/data.json | jq -r .name')).toBe(true);
    expect(check('pwd')).toBe(true);
    expect(check('echo hello')).toBe(true);
    expect(check('cat src/nonexistent.ts')).toBe(true);
  });

  it('blocks escapes outside readable roots, protected paths, and recursive traversal over protected subtrees', () => {
    expect(check(`cat ${join(outside, 'secret.txt')}`)).toBe(false);
    expect(check('cat ../outside/secret.txt')).toBe(false);
    expect(check('cat /etc/passwd')).toBe(false);
    expect(check('ls /etc')).toBe(false);
    expect(check('cat data/relay.db')).toBe(false);
    expect(check(`cat ${protectedInWork}`)).toBe(false);
    expect(check(`cat ${join(protectedOutside, 'Cookies')}`)).toBe(false);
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

  it.skipIf(process.platform === 'win32')('blocks symlink escapes and symlink-following flags when unsandboxed', () => {
    expect(check('cat link-inside.ts')).toBe(true);
    expect(check('cat link-outside.txt')).toBe(false);
    expect(check('cat link-dangling.txt')).toBe(false);
    expect(check('ls link-outside-dir')).toBe(false);
    expect(check('ls link-outside-dir/')).toBe(false);
    expect(check('rg -n secret link-outside-dir')).toBe(false);
    expect(check('cat src/nested-outside-link/secret.txt')).toBe(false);
    // Without symlink-following flags, rg/find/tree/du stay within src; with them they are rejected.
    expect(check('rg -L -n secret src')).toBe(false);
    expect(check('rg --follow -n secret src')).toBe(false);
    expect(check('find -L src -type f')).toBe(false);
    expect(check('find src -follow')).toBe(false);
    expect(check('tree -l src')).toBe(false);
    expect(check('ls -L src')).toBe(false);
    expect(check('du -L src')).toBe(false);
    expect(check('grep -r secret src')).toBe(false);
    expect(check('grep -R secret src')).toBe(false);
  });

  it('blocks indirect file-reading options and bad commandCwd overrides when unsandboxed', () => {
    expect(check('wc --files0-from=src/app.ts')).toBe(false);
    expect(check('file -f src/app.ts')).toBe(false);
    expect(check('rg -f src/app.ts src')).toBe(false);
    expect(check('rg --ignore-file=src/app.ts src')).toBe(false);
    expect(check('grep -f src/app.ts src/app.ts')).toBe(false);
    expect(check('sha256sum -c src/app.ts')).toBe(false);
    expect(check('shasum -c src/app.ts')).toBe(false);
    expect(check('md5sum --check src/app.ts')).toBe(false);
    expect(check('diff -r src src')).toBe(false);
    expect(check('diff -X src/app.ts src/app.ts src/data.json')).toBe(false);
    expect(check('find src -samefile /etc/passwd')).toBe(false);
    expect(check('find src -newer /etc/passwd')).toBe(false);
    expect(check('jq --rawfile x /etc/passwd .')).toBe(false);
    expect(check('jq -f src/data.json src/data.json')).toBe(false);
    expect(check('realpath --relative-to=/etc src/app.ts')).toBe(false);
    // Per-command cwd override.
    expect(check('cat app.ts', { commandCwd: 'src' })).toBe(true);
    expect(check('cat secret.txt', { commandCwd: '../outside' })).toBe(false);
    expect(check('cat app.ts', { commandCwd: null })).toBe(false);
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
            permission,
            outsideSandbox: Boolean(opts.outsideSandbox),
            sandboxed: true,
            cwd: work,
            protectedPaths: [outside],
            platform: 'linux',
          },
        );
      case 'cursor':
        return cursorPermissionDecision(
          permission,
          { kind: 'execute', title: `\`${command}\``, rawInput: { command } },
          work,
          [],
          [outside],
          [],
          undefined,
          'linux',
        ).allow;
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
        const described = gooseCallInfo({ kind: 'other', title: `shell · ${command}`, rawInput: { command } }, undefined);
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
        const res = withLang('en', () => openhandsDecide(permission, { kind: 'execute', title: command, command }));
        return res === undefined || res.allow;
      }
      case 'pi': {
        // piDecide uses process.platform; only assert on POSIX here.
        const res = await withLang('en', () => piDecide({ permission }, { toolName: 'bash', input: { command } }));
        return res.allow;
      }
      default:
        throw new Error(`Unknown CLI: ${cli}`);
    }
  };

  const ALL_CLIS = ['claude', 'cursor', 'antigravity', 'grok', 'copilot', 'muse', 'opencode', 'goose', 'cline', 'openhands', 'pi'] as const;

  it.each(ALL_CLIS)(
    '%s: auto-allows pure file-reading commands in read-only and edit (Approve for me), gates non-read commands in read-only',
    async (cli) => {
      if (cli === 'pi' && process.platform === 'win32') return;
      // Pure file-reading commands inside the workspace run without asking in both read-only and edit.
      for (const cmd of ['cat a.txt', "sed -n '1,5p' a.txt", 'ls -la', 'head -n 5 a.txt | wc -l']) {
        expect(await decideFor(cli, 'read-only', cmd), `${cli} read-only ${cmd}`).toBe(true);
        expect(await decideFor(cli, 'edit', cmd), `${cli} edit ${cmd}`).toBe(true);
      }
      // Non-read-only commands never auto-allow in read-only.
      for (const cmd of ['touch b.txt', 'npm test', 'git status', 'cat a.txt > b.txt', 'rm a.txt']) {
        expect(await decideFor(cli, 'read-only', cmd), `${cli} read-only ${cmd}`).toBe(false);
      }
      // Unsandboxed CLIs (Cursor, Antigravity) still gate read-only commands targeting outside the workspace.
      if (cli === 'cursor' || cli === 'antigravity') {
        const outsideCmd = `cat ${join(outside, 'secret.txt')}`;
        expect(await decideFor(cli, 'read-only', outsideCmd), `${cli} read-only outside`).toBe(false);
        expect(await decideFor(cli, 'edit', outsideCmd), `${cli} edit outside`).toBe(false);
        expect(await decideFor(cli, 'edit', 'npm test'), `${cli} edit npm test`).toBe(false);
      }
      // Claude Code never auto-allows outsideSandbox; Muse never auto-allows network checks.
      if (cli === 'claude') {
        expect(await decideFor(cli, 'read-only', 'cat a.txt', { outsideSandbox: true })).toBe(false);
        expect(await decideFor(cli, 'edit', 'cat a.txt', { outsideSandbox: true })).toBe(false);
      }
      if (cli === 'muse') {
        expect(await decideFor(cli, 'read-only', 'cat a.txt', { network: true })).toBe(false);
      }
    },
  );
});
