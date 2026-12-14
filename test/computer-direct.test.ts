/*
 * The computer beside Harness Relay (src/server/computer/direct.ts): its address as RELAY_COMPUTER gives it,
 * and its token read from its file into one `cua` process's environment, never anywhere else.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ComputerTokenError,
  directAddress,
  directRef,
  parseDirectComputer,
  readComputerToken,
  TOKEN_MAX,
  withComputerToken,
} from '../src/server/computer/direct';
import { cuaProcesses } from '../src/server/computer/launch';
import type { StdioMcpOptions } from '../src/server/computer/mcp';
import { stuck } from './timeouts';

describe('the computer beside Harness Relay', () => {
  it('reads direct:<host>:<port>, a DNS name or an IPv4 address, and nothing else', () => {
    expect(parseDirectComputer('direct:computer:3211')).toEqual({ host: 'computer', port: 3211 });
    expect(parseDirectComputer(' direct:Cua-Desktop.internal:1 ')).toEqual({ host: 'cua-desktop.internal', port: 1 });
    expect(parseDirectComputer('direct:10.0.0.7:65535')).toEqual({ host: '10.0.0.7', port: 65535 });
    for (const bad of [
      '',
      'direct:',
      'direct:computer',
      'direct::3211',
      'direct:computer:0',
      'direct:computer:65536',
      'direct:computer:123456',
      'direct:-computer:3211',
      'direct:computer-:3211',
      'direct:comp_uter:3211',
      'direct:[::1]:3211',
      'direct:computer:3211/path',
      'direct:user@computer:3211',
      'local:computer:3211',
      'http://computer:3211',
      'direct:computer:3211\nx',
      `direct:${'a'.repeat(254)}:3211`,
    ])
      expect(parseDirectComputer(bad), bad).toBeUndefined();
    const at = { host: 'computer', port: 3211 };
    expect(directRef(at)).toBe('direct:computer:3211');
    expect(directAddress(at)).toBe('computer:3211');
  });

  it('reads its token from its file, trimmed, and says why when there is none', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-computer-token-'));
    const file = join(dir, 'token');
    writeFileSync(file, '  0123abcd\n');
    expect(readComputerToken(file)).toBe('0123abcd');
    expect(() => readComputerToken(join(dir, 'missing'))).toThrow(new ComputerTokenError(`${join(dir, 'missing')}: ENOENT`));
    writeFileSync(file, ' \n');
    expect(() => readComputerToken(file)).toThrow(`${file} is empty`);
    writeFileSync(file, 'two tokens');
    expect(() => readComputerToken(file)).toThrow(`${file} does not hold one token`);
    writeFileSync(file, 'x'.repeat(4097));
    expect(() => readComputerToken(file)).toThrow(ComputerTokenError);
    // Its message names the file, never what is in it.
    writeFileSync(file, 'secret value');
    try {
      readComputerToken(file);
    } catch (err) {
      expect((err as Error).message).not.toContain('secret');
    }
  });

  it('reads a token file as a file, no further than a token can be', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-computer-token-'));
    const file = join(dir, 'token');
    // The longest token, with a Windows line end, is read whole.
    writeFileSync(file, 'x'.repeat(TOKEN_MAX) + '\r\n');
    expect(readComputerToken(file)).toBe('x'.repeat(TOKEN_MAX));
    // Past a token, whatever follows: never its first part taken for the token.
    writeFileSync(file, 'x'.repeat(TOKEN_MAX) + '\n\n\nmore');
    expect(() => readComputerToken(file)).toThrow(`${file}: longer than a token`);
    writeFileSync(file, 'x'.repeat(1 << 20));
    expect(() => readComputerToken(file)).toThrow(`${file}: longer than a token`);
    mkdirSync(join(dir, 'folder'));
    expect(() => readComputerToken(join(dir, 'folder'))).toThrow(ComputerTokenError);
  });

  it.skipIf(process.platform === 'win32')(
    'never waits on a pipe or reads on through a device, and follows a link to a file',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'relay-computer-token-'));
      // A pipe nobody writes to: opening it to read would wait for a writer, reading it for its end.
      execFileSync('mkfifo', [join(dir, 'pipe')]);
      expect(() => readComputerToken(join(dir, 'pipe'))).toThrow(`${join(dir, 'pipe')}: not a regular file`);
      expect(() => readComputerToken('/dev/zero')).toThrow('/dev/zero: not a regular file');
      // Compose's and Kubernetes' secrets can be links.
      writeFileSync(join(dir, 'real'), 'abc123\n');
      symlinkSync(join(dir, 'real'), join(dir, 'link'));
      expect(readComputerToken(join(dir, 'link'))).toBe('abc123');
    },
    stuck(10_000),
  );

  it('gives the token to one cua process’s environment, a copy of it, and nothing without a computer', () => {
    const env = { CUA_HOME: '/h', PATH: '/bin' };
    expect(withComputerToken(env, undefined)).toBe(env);
    const direct = { host: 'computer', port: 3211, tokenFile: '/run/secrets/relay_computer_token' };
    const read = (p: string) => (p === direct.tokenFile ? 'abc123\n' : '');
    expect(withComputerToken(env, direct, read)).toEqual({ CUA_HOME: '/h', PATH: '/bin', CUA_ENV_TOKEN: 'abc123' });
    expect(env).toEqual({ CUA_HOME: '/h', PATH: '/bin' });
    // Read again each time: a token changed in its file is the one the next cua process gets.
    let token = 'first';
    const again = () => withComputerToken(env, direct, () => token).CUA_ENV_TOKEN;
    expect(again()).toBe('first');
    token = 'second';
    expect(again()).toBe('second');
  });

  it('starts each cua, its commands and its MCP server, with the token read then, in that process’s environment alone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-computer-token-'));
    const tokenFile = join(dir, 'token');
    writeFileSync(tokenFile, 'first-token\n');
    const direct = { host: 'computer', port: 3211, tokenFile };
    const envs: NodeJS.ProcessEnv[] = [];
    const started: StdioMcpOptions[] = [];
    const before = { ...process.env };
    const launch = (d?: typeof direct) =>
      cuaProcesses({
        bin: () => '/x/cua',
        ...(d ? { direct: d } : {}),
        tmp: () => '/tmp/relay',
        env: () => ({ CUA_HOME: '/h', PATH: '/bin' }),
        runner: (_bin, env) => async () => {
          envs.push(env());
          return { code: 0, stdout: '', stderr: '', timedOut: false, aborted: false } as never;
        },
        startStdio: async (o) => {
          started.push(o);
          return { alive: true, call: async () => ({ text: '', images: [], isError: false }), close: () => undefined };
        },
      });
    const p = launch(direct);
    expect(p.direct).toEqual({ ref: 'direct:computer:3211', address: 'computer:3211' });
    await p.run(['--json', 'sb', 'info', 'direct:computer:3211'], { timeoutMs: 1000 });
    await p.startMcp('direct:computer:3211', () => undefined);
    expect(envs[0]).toEqual({ CUA_HOME: '/h', PATH: '/bin', CUA_ENV_TOKEN: 'first-token' });
    expect(started[0]).toMatchObject({
      bin: '/x/cua',
      args: ['mcp', '--sandbox', 'direct:computer:3211', '--permissions', 'computer:all'],
      env: { CUA_HOME: '/h', PATH: '/bin', CUA_ENV_TOKEN: 'first-token' },
      cwd: '/h',
    });
    // A token changed in its file: the next cua takes the new one (Compose's secret, after a restart).
    writeFileSync(tokenFile, 'second-token\n');
    await p.run(['--json', 'sb', 'info', 'direct:computer:3211'], { timeoutMs: 1000 });
    expect(envs[1]?.CUA_ENV_TOKEN).toBe('second-token');
    // Its file gone: no cua starts with it, and the error names the file alone.
    rmSync(tokenFile);
    await expect(p.startMcp('direct:computer:3211', () => undefined)).rejects.toThrow(ComputerTokenError);
    await expect(p.run(['--json', 'sb', 'info', 'direct:computer:3211'], { timeoutMs: 1000 })).rejects.toThrow(ComputerTokenError);
    expect(started).toHaveLength(1);
    // Never on a command line, never in the server's own environment.
    expect(JSON.stringify(started.map((o) => o.args))).not.toContain('token');
    expect(process.env).toEqual(before);
    // Without the computer beside Harness Relay: no token, no direct sandbox.
    const local = launch();
    expect(local.direct).toBeUndefined();
    await local.run(['--json', 'sb', 'ls'], { timeoutMs: 1000 });
    expect(envs.at(-1)).toEqual({ CUA_HOME: '/h', PATH: '/bin' });
  });
});
