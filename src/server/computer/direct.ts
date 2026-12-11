import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';

/*
 * The computer beside Harness Relay (`RELAY_COMPUTER=direct:<host>:<port>`): a Cua desktop that is already
 * running where this server reaches it over the network, with `cua-spacesd` on that port taking a token
 * (`RELAY_COMPUTER_TOKEN_FILE`). It is the Docker setup's `computer` service (`compose.computer.yaml`,
 * docs/docker.md, "The computer tools"): Harness Relay in a container cannot make computers, which would take
 * the machine's own Docker, so the desktop runs as a container of its own beside it and is every chat's
 * computer. `cua` drives it as a `direct:` sandbox (`cua mcp --sandbox direct:<host>:<port>`, `sb info`,
 * `sb cp`), which Harness Relay never makes, suspends or deletes: Compose starts and stops it.
 *
 * The token is read from its file each time `cua` starts, into that process's environment alone
 * (`CUA_ENV_TOKEN`), never the server's (which agents' commands inherit) nor a command line; its file is one
 * of the paths kept from agents below full access (`protectedReads()`).
 */

/** Where the computer beside Harness Relay is: its host and its `cua-spacesd` port. */
export interface DirectComputer {
  host: string;
  port: number;
  /** The file its token is in (an absolute path). */
  tokenFile: string;
}

/** The host and port of `direct:<host>:<port>`: a DNS name or an IPv4 address, and a port; undefined for anything else. */
export function parseDirectComputer(value: string): { host: string; port: number } | undefined {
  const m = /^direct:([A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?):(\d{1,5})$/.exec(value.trim());
  if (!m) return undefined;
  const port = Number(m[2]);
  if (port < 1 || port > 65535) return undefined;
  return { host: m[1]!.toLowerCase(), port };
}

/** The sandbox `cua` drives: `direct:<host>:<port>`. */
export const directRef = (c: Pick<DirectComputer, 'host' | 'port'>) => `direct:${c.host}:${c.port}`;

/** What the panel and Settings call it: `<host>:<port>`. */
export const directAddress = (c: Pick<DirectComputer, 'host' | 'port'>) => `${c.host}:${c.port}`;

/** Its token could not be read: why, in English (the panel says it in the user's language, `ComputerError`). */
export class ComputerTokenError extends Error {}

/** The longest token taken: a token file is read this far and no further. */
export const TOKEN_MAX = 4096;

/**
 * A token file's text, read as a regular file only and no further than a token can be: a pipe or a device
 * named for it (`/dev/zero`) never holds the server's event loop, which reads it each time `cua` starts. A link
 * is followed, as Compose's and Kubernetes' secrets can be links.
 */
export function readTokenFile(path: string): string {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    if (!fstatSync(fd).isFile()) throw Object.assign(new Error('not a file'), { code: 'not a regular file' });
    // A token and its line's end (\r\n) fit; a file that fills the buffer holds more than one token can be.
    const buf = Buffer.alloc(TOKEN_MAX + 3);
    let n = 0;
    for (let got = 1; got > 0 && n < buf.length; n += got) got = readSync(fd, buf, n, buf.length - n, null);
    if (n === buf.length) throw Object.assign(new Error('too long'), { code: 'longer than a token' });
    return buf.subarray(0, n).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

/** The computer's token, from its file (its whitespace trimmed); thrown when there is none. */
export function readComputerToken(file: string, read: (path: string) => string = readTokenFile): string {
  let text: string;
  try {
    text = read(file);
  } catch (err) {
    throw new ComputerTokenError(`${file}: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`);
  }
  const token = text.trim();
  if (!token) throw new ComputerTokenError(`${file} is empty`);
  if (/\s/.test(token) || token.length > TOKEN_MAX) throw new ComputerTokenError(`${file} does not hold one token`);
  return token;
}

/** `cua`'s environment with the computer's token in it (`CUA_ENV_TOKEN`), for one `cua` process. */
export function withComputerToken(
  env: NodeJS.ProcessEnv,
  direct: DirectComputer | undefined,
  read?: (path: string) => string,
): NodeJS.ProcessEnv {
  if (!direct) return env;
  return { ...env, CUA_ENV_TOKEN: readComputerToken(direct.tokenFile, read) };
}
