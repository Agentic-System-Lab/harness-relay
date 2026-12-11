/*
 * The computer beside Harness Relay (src/server/computer/direct.ts): its address as RELAY_COMPUTER gives it,
 * and its token read from its file into one `cua` process's environment, never anywhere else.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ComputerTokenError,
  directAddress,
  directRef,
  parseDirectComputer,
  readComputerToken,
  withComputerToken,
} from '../src/server/computer/direct';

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
});
