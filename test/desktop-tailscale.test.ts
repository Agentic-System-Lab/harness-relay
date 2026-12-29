import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  findTailscale,
  freeHttpsPort,
  inspectTailscale,
  isTailscaleSetupReady,
  normalizeTsNetHost,
  parseStatus,
  persistentSharePlan,
  phoneAddressRoute,
  resolvePhoneAddress,
  servedUrl,
  servedUrlState,
  setupPersistentTailscale,
  shareOutcome,
  sharePlan,
  Tailscale,
  tailscaleLink,
  type TailscaleClient,
} from '../src/server/tailscale';

const dir = mkdtempSync(join(tmpdir(), 'relay-tailscale-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const posixIt = process.platform === 'win32' ? it.skip : it;

describe('finding tailscale', () => {
  it('looks on PATH first', () => {
    const exists = (p: string) => p === '/opt/bin/tailscale' || p === '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
    expect(findTailscale({ PATH: '/usr/bin:/opt/bin' }, 'darwin', exists)).toBe('/opt/bin/tailscale');
  });

  it("uses the Mac app's own binary when the command is not installed", () => {
    const exists = (p: string) => p === '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
    expect(findTailscale({ PATH: '/usr/bin' }, 'darwin', exists)).toBe('/Applications/Tailscale.app/Contents/MacOS/Tailscale');
  });

  it('finds tailscale.exe on Windows, on PATH/Path (quoted or not) or in Program Files / Tailscale IPN', () => {
    expect(findTailscale({ PATH: 'C:\\Windows;C:\\Tools\\' }, 'win32', (p) => p === 'C:\\Tools\\tailscale.exe')).toBe(
      'C:\\Tools\\tailscale.exe',
    );
    // Plain env objects from mergeWindowsEnv keep Windows' `Path` casing and may contain quoted/blank segments.
    expect(
      findTailscale(
        { Path: 'C:\\Windows; "   " ; "C:\\Custom Tailscale\\" ' },
        'win32',
        (p) => p === 'C:\\Custom Tailscale\\tailscale.exe',
      ),
    ).toBe('C:\\Custom Tailscale\\tailscale.exe');
    // Blank ProgramFiles falls back to C:\Program Files.
    expect(findTailscale({ Path: '', ProgramFiles: '  ' }, 'win32', (p) => p === 'C:\\Program Files\\Tailscale\\tailscale.exe')).toBe(
      'C:\\Program Files\\Tailscale\\tailscale.exe',
    );
    expect(
      findTailscale({ PATH: 'C:\\Windows', ProgramFiles: 'D:\\Programs' }, 'win32', (p) => p === 'D:\\Programs\\Tailscale\\tailscale.exe'),
    ).toBe('D:\\Programs\\Tailscale\\tailscale.exe');
    // Case-insensitive PROGRAMFILES and legacy Tailscale IPN folder.
    expect(
      findTailscale(
        { Path: 'C:\\Windows', PROGRAMFILES: 'C:\\Program Files' },
        'win32',
        (p) => p === 'C:\\Program Files\\Tailscale IPN\\tailscale.exe',
      ),
    ).toBe('C:\\Program Files\\Tailscale IPN\\tailscale.exe');
    // ProgramFiles(x86) fallback for 32-bit installs.
    expect(
      findTailscale(
        { Path: 'C:\\Windows', 'ProgramFiles(x86)': 'C:\\Program Files (x86)' },
        'win32',
        (p) => p === 'C:\\Program Files (x86)\\Tailscale\\tailscale.exe',
      ),
    ).toBe('C:\\Program Files (x86)\\Tailscale\\tailscale.exe');
  });

  it('falls back to fixed Windows install paths in WSL only when no Linux tailscale exists, without scanning Windows PATH', () => {
    const probed: string[] = [];
    const exists = (p: string) => {
      probed.push(p);
      return p === '/mnt/c/Program Files/Tailscale/tailscale.exe';
    };
    const found = findTailscale({ PATH: '/usr/bin:/mnt/c/Slow/Dir' }, 'linux', exists, ['/mnt/c']);
    expect(found).toBe('/mnt/c/Program Files/Tailscale/tailscale.exe');
    expect(probed).not.toContain('/mnt/c/Slow/Dir/tailscale');
    // Linux tailscale wins over Windows' when both exist.
    expect(
      findTailscale(
        { PATH: '/usr/bin' },
        'linux',
        (p) => p === '/usr/bin/tailscale' || p === '/mnt/c/Program Files/Tailscale/tailscale.exe',
        ['/mnt/c'],
      ),
    ).toBe('/usr/bin/tailscale');
  });

  it('is undefined when there is none', () => {
    expect(findTailscale({ PATH: '/usr/bin' }, 'linux', () => false, [])).toBeUndefined();
  });
});

describe('tailscale status', () => {
  it("reads whether it runs and this computer's name, without the final dot", () => {
    const json = JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'My-Mac.tail1234.ts.net.' } });
    expect(parseStatus(json)).toEqual({ running: true, dnsName: 'my-mac.tail1234.ts.net' });
  });

  it('is not running when signed out, or on output that is not JSON', () => {
    expect(parseStatus(JSON.stringify({ BackendState: 'NeedsLogin', Self: { DNSName: '' } }))).toEqual({
      running: false,
      dnsName: undefined,
    });
    expect(parseStatus('failed to connect to local tailscaled')).toEqual({ running: false });
  });
});

describe('the shared address', () => {
  const config = (hostPort: string, proxy: string) =>
    JSON.stringify({ TCP: { '443': { HTTPS: true } }, Web: { [hostPort]: { Handlers: { '/': { Proxy: proxy } } } } });

  it('is the HTTPS name when the port is shared on 443', () => {
    expect(servedUrl(config('my-mac.tail1234.ts.net:443', 'http://127.0.0.1:8787'), 8787)).toBe('https://my-mac.tail1234.ts.net');
  });

  it('does not use a public Funnel as the private pairing address', () => {
    const host = 'computer.tail1234.ts.net:443';
    const status = { ...JSON.parse(config(host, 'http://127.0.0.1:8787')), AllowFunnel: { [host]: true } };
    expect(servedUrl(JSON.stringify(status), 8787)).toBeUndefined();
    expect(sharePlan(JSON.stringify(status), 8787)).toEqual({ kind: 'share', https: 8443 });
  });

  it('skips an HTTP listener for pairing and leaves its port alone', () => {
    const status = JSON.parse(config('pc.example.ts.net:443', 'http://127.0.0.1:8787'));
    status.TCP['443'] = { HTTP: true };
    expect(servedUrl(JSON.stringify(status), 8787)).toBeUndefined();
    expect(sharePlan(JSON.stringify(status), 8787)).toEqual({ kind: 'share', https: 8443 });
    status.TCP['8443'] = { HTTPS: true };
    status.Web['pc.example.ts.net:8443'] = status.Web['pc.example.ts.net:443'];
    expect(servedUrl(JSON.stringify(status), 8787)).toBe('https://pc.example.ts.net:8443');
  });

  it('keeps another HTTPS port, accepts uppercase localhost and trailing dots, and recognizes Foreground sessions', () => {
    expect(servedUrl(config('my-mac.tail1234.ts.net:8443', 'http://localhost:8787'), 8787)).toBe('https://my-mac.tail1234.ts.net:8443');
    expect(servedUrl(config('DESKTOP-PC.tail1234.ts.net.:443', 'HTTP://LOCALHOST:8787/'), 8787)).toBe('https://desktop-pc.tail1234.ts.net');
    const fg = JSON.stringify({
      Foreground: {
        'sess-1': {
          TCP: { '443': { HTTPS: true } },
          Web: { 'my-win.tail1234.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8787' } } } },
        },
      },
    });
    expect(servedUrl(fg, 8787)).toBe('https://my-win.tail1234.ts.net');
    expect(sharePlan(fg, 8787)).toEqual({ kind: 'shared', url: 'https://my-win.tail1234.ts.net' });
  });

  it('rejects Foreground Funnel, HTTP/TCPForward, trailing-dot mismatches, malformed host keys, non-string Proxy, and cross-layer conflicts', () => {
    const fgFunnel = JSON.stringify({
      Foreground: {
        'sess-1': {
          TCP: { '443': { HTTPS: true } },
          Web: { 'My-Win.tail1234.ts.net.:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8787' } } } },
          AllowFunnel: { 'my-win.tail1234.ts.net:443': true },
        },
      },
    });
    expect(servedUrl(fgFunnel, 8787)).toBeUndefined();
    expect(freeHttpsPort(fgFunnel, 8787)).toBe(8443);

    // Top-level Web sharing Relay conflicted by a Foreground AllowFunnel, TCPForward, or extra handler (even with trailing-dot mismatch).
    const crossFunnel = JSON.stringify({
      TCP: { '443': { HTTPS: true } },
      Web: { 'my-win.tail1234.ts.net.:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8787' } } } },
      Foreground: { s1: { AllowFunnel: { 'my-win.tail1234.ts.net:443': true } } },
    });
    expect(servedUrl(crossFunnel, 8787)).toBeUndefined();
    expect(freeHttpsPort(crossFunnel, 8787)).toBe(8443);

    const crossTcpForward = JSON.stringify({
      Web: { 'my-win.tail1234.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8787' } } } },
      Foreground: { s1: { TCP: { '443': { TCPForward: '127.0.0.1:22' } } } },
    });
    expect(servedUrl(crossTcpForward, 8787)).toBeUndefined();
    expect(freeHttpsPort(crossTcpForward, 8787)).toBe(8443);

    const crossOtherPath = JSON.stringify({
      Web: { 'my-win.tail1234.ts.net.:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8787' } } } },
      Foreground: { s1: { Web: { 'my-win.tail1234.ts.net:443': { Handlers: { '/api': { Proxy: 'http://127.0.0.1:3000' } } } } } },
    });
    expect(servedUrl(crossOtherPath, 8787)).toBeUndefined();
    expect(freeHttpsPort(crossOtherPath, 8787)).toBe(8443);

    // Colon-less malformed Web key must never bypass TCP conflict checks or emit a pairing URL.
    const noPortKey = JSON.stringify({
      TCP: { '443': { HTTP: true } },
      Web: { 'my-win.tail1234.ts.net': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8787' } } } },
    });
    expect(servedUrl(noPortKey, 8787)).toBeUndefined();

    // Non-string Proxy values in malformed JSON fail closed without throwing.
    for (const badProxy of [8787, {}, ['http://127.0.0.1:8787'], true]) {
      const malformed = JSON.stringify({
        TCP: { '443': { HTTPS: true } },
        Web: { 'my-win.tail1234.ts.net:443': { Handlers: { '/': { Proxy: badProxy } } } },
      });
      expect(servedUrl(malformed, 8787)).toBeUndefined();
      expect(freeHttpsPort(malformed, 8787)).toBe(8443);
    }

    const fgOtherService = JSON.stringify({
      Foreground: {
        'sess-1': {
          TCP: { '443': { HTTPS: true } },
          Web: { 'my-win.tail1234.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } },
        },
      },
    });
    expect(servedUrl(fgOtherService, 8787)).toBeUndefined();
    expect(freeHttpsPort(fgOtherService, 8787)).toBe(8443);
  });

  it('is undefined when another port, or nothing, is shared', () => {
    expect(servedUrl(config('my-mac.tail1234.ts.net:443', 'http://127.0.0.1:9999'), 8787)).toBeUndefined();
    expect(servedUrl('{}', 8787)).toBeUndefined();
    expect(servedUrl('not json', 8787)).toBeUndefined();
  });
});

describe('sharing with the tailnet', () => {
  const run = (o: Partial<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }>) =>
    shareOutcome({ code: 0, stdout: '', stderr: '', timedOut: false, ...o });

  it('reads the address from a successful run', () => {
    const stdout = 'Available within your tailnet:\n\nhttps://my-mac.tail1234.ts.net/\n|-- / proxy http://127.0.0.1:8787\n';
    expect(run({ stdout })).toEqual({ kind: 'shared', url: 'https://my-mac.tail1234.ts.net' });
  });

  it("opens Tailscale's page when Serve has to be turned on first", () => {
    const stdout = 'Serve is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/serve?node=abc123\n';
    expect(run({ code: null, timedOut: true, stdout })).toEqual({
      kind: 'needs-approval',
      link: 'https://login.tailscale.com/f/serve?node=abc123',
    });
  });

  it('opens only pages of Tailscale', () => {
    expect(tailscaleLink('visit https://evil.example/login.tailscale.com now')).toBeUndefined();
    expect(tailscaleLink('see https://tailscale.com/kb/1312/serve')).toBe('https://tailscale.com/kb/1312/serve');
  });

  it('tells a Linux user without the right to change settings what to run', () => {
    expect(run({ code: 1, stderr: 'Access denied: serve config denied' }).kind).toBe('access-denied');
  });

  it('passes any other failure on', () => {
    expect(run({ code: 1, stderr: 'boom' })).toEqual({ kind: 'failed', output: 'boom' });
    expect(run({ code: null, timedOut: true })).toEqual({ kind: 'failed', output: 'timed out' });
  });
});

describe('where to share without taking over what is shared', () => {
  const web = (entries: Record<string, string>) =>
    JSON.stringify({
      Web: Object.fromEntries(Object.entries(entries).map(([hostPort, proxy]) => [hostPort, { Handlers: { '/': { Proxy: proxy } } }])),
    });

  it('shares nothing when what is shared cannot be read, since it could take over a port or Funnel', () => {
    // The command failed or timed out…
    expect(sharePlan(undefined, 8787)).toEqual({ kind: 'unknown' });
    // …or printed something that is not its JSON.
    expect(sharePlan('Error: connection refused', 8787)).toEqual({ kind: 'unknown' });
    expect(sharePlan('{"Web": ', 8787)).toEqual({ kind: 'unknown' });
  });

  it('shares on the first free HTTPS port, or says where it is shared already', () => {
    expect(sharePlan('', 8787)).toEqual({ kind: 'share', https: 443 });
    expect(sharePlan('{}', 8787)).toEqual({ kind: 'share', https: 443 });
    expect(sharePlan('null', 8787)).toEqual({ kind: 'share', https: 443 });
    expect(sharePlan(web({ 'my-mac.ts.net:443': 'http://127.0.0.1:3000' }), 8787)).toEqual({ kind: 'share', https: 8443 });
    expect(sharePlan(web({ 'my-mac.ts.net:8443': 'http://127.0.0.1:8787' }), 8787)).toEqual({
      kind: 'shared',
      url: 'https://my-mac.ts.net:8443',
    });
    const full = web({
      'a.ts.net:443': 'http://127.0.0.1:1',
      'a.ts.net:8443': 'http://127.0.0.1:2',
      'a.ts.net:10000': 'http://127.0.0.1:3',
    });
    expect(sharePlan(full, 8787)).toEqual({ kind: 'ports-taken' });
  });

  it('is 443 when nothing is shared, or when it already shares this port', () => {
    expect(freeHttpsPort('{}', 8787)).toBe(443);
    expect(freeHttpsPort('', 8787)).toBe(443);
    expect(freeHttpsPort(web({ 'my-mac.ts.net:443': 'http://127.0.0.1:8787' }), 8787)).toBe(443);
  });

  it('moves to 8443, then 10000, when another service has 443', () => {
    expect(freeHttpsPort(web({ 'my-mac.ts.net:443': 'http://127.0.0.1:3000' }), 8787)).toBe(8443);
    expect(freeHttpsPort(web({ 'my-mac.ts.net:443': 'http://127.0.0.1:3000', 'my-mac.ts.net:8443': 'http://127.0.0.1:9999' }), 8787)).toBe(
      10000,
    );
  });

  it('counts a port forwarded as plain TCP, or a / that serves files or text, as taken', () => {
    expect(freeHttpsPort(JSON.stringify({ TCP: { '443': { TCPForward: '127.0.0.1:22' } } }), 8787)).toBe(8443);
    const files = JSON.stringify({ Web: { 'my-mac.ts.net:443': { Handlers: { '/': { Path: '/srv/www' } } } } });
    expect(freeHttpsPort(files, 8787)).toBe(8443);
  });

  it('never takes a port published to the internet (Funnel), which sharing it for the tailnet would turn off', () => {
    const funnel = JSON.stringify({
      TCP: { '443': { HTTPS: true } },
      Web: { 'my-mac.ts.net:443': { Handlers: { '/webhook': { Proxy: 'http://127.0.0.1:3000' } } } },
      AllowFunnel: { 'my-mac.ts.net:443': true },
    });
    expect(freeHttpsPort(funnel, 8787)).toBe(8443);
    expect(freeHttpsPort(JSON.stringify({ AllowFunnel: { 'my-mac.ts.net:443': false } }), 8787)).toBe(443);
  });

  it('leaves a port alone when only another path is shared there', () => {
    const other = JSON.stringify({ Web: { 'my-mac.ts.net:443': { Handlers: { '/grafana': { Proxy: 'http://127.0.0.1:3000' } } } } });
    expect(freeHttpsPort(other, 8787)).toBe(8443);
    const conflict = JSON.parse(other);
    conflict.Web['my-mac.ts.net:443'].Handlers = { '/': { Proxy: 'http://127.0.0.1:8787' }, '/api': { Proxy: 'http://127.0.0.1:3000' } };
    expect(servedUrl(JSON.stringify(conflict), 8787)).toBeUndefined();
    expect(sharePlan(JSON.stringify(conflict), 8787)).toEqual({ kind: 'share', https: 8443 });
  });

  it('is undefined when every usual port is taken', () => {
    expect(
      freeHttpsPort(
        web({ 'a.ts.net:443': 'http://127.0.0.1:1', 'a.ts.net:8443': 'http://127.0.0.1:2', 'a.ts.net:10000': 'http://127.0.0.1:3' }),
        8787,
      ),
    ).toBeUndefined();
  });
});

describe('routing phone-address lookups', () => {
  it('routes by allowed .ts.net hosts and desktop parent presence', async () => {
    expect(phoneAddressRoute([], true)).toBe('none');
    expect(phoneAddressRoute(['example.com'], false)).toBe('none');
    expect(phoneAddressRoute(['DESKTOP-1.TAIL1234.TS.NET'], true)).toBe('desktop-parent');
    expect(phoneAddressRoute(['desktop-1.tail1234.ts.net'], false)).toBe('local-tailscale');

    let parentCalls = 0;
    let localCalls = 0;
    expect(
      await resolvePhoneAddress({
        extraHosts: ['example.com'],
        port: 8787,
        askParent: async () => {
          parentCalls++;
          return 'https://ignored.ts.net';
        },
        localServedUrl: async () => {
          localCalls++;
          return 'https://ignored.ts.net';
        },
      }),
    ).toBeUndefined();
    expect([parentCalls, localCalls]).toEqual([0, 0]);

    expect(
      await resolvePhoneAddress({
        extraHosts: ['DESKTOP-1.TAIL1234.TS.NET'],
        port: 8787,
        askParent: async (p) => {
          parentCalls++;
          return `https://desktop-1.tail1234.ts.net:${p}`;
        },
        localServedUrl: async () => {
          localCalls++;
          return 'https://should-not-run.ts.net';
        },
      }),
    ).toBe('https://desktop-1.tail1234.ts.net:8787');
    expect([parentCalls, localCalls]).toEqual([1, 0]);

    expect(
      await resolvePhoneAddress({
        extraHosts: ['desktop-1.tail1234.ts.net'],
        port: 8787,
        localServedUrl: async () => {
          localCalls++;
          return 'https://desktop-1.tail1234.ts.net';
        },
      }),
    ).toBe('https://desktop-1.tail1234.ts.net');
    expect([parentCalls, localCalls]).toEqual([1, 1]);
  });
});

describe('the tailscale command', () => {
  /** A fake tailscale: records its arguments, answers as a real one would. */
  function fake(script: string): { bin: string; calls: () => string[] } {
    const bin = join(dir, `tailscale-${Math.random().toString(36).slice(2)}`);
    const log = `${bin}.calls`;
    writeFileSync(bin, `#!/bin/sh\necho "$*" >> '${log}'\n${script}\n`);
    chmodSync(bin, 0o755);
    return { bin, calls: () => readFileSync(log, 'utf8').trim().split('\n') };
  }
  const env = { PATH: '/usr/bin:/bin' };

  posixIt('reads the status and the shared address', async () => {
    const t = fake(`case "$1 $2" in
  "status --json") echo '{"BackendState":"Running","Self":{"DNSName":"My-Mac.tail1.ts.net."}}' ;;
  "serve status") echo '{"Web":{"my-mac.tail1.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:8787"}}}}}' ;;
esac`);
    const ts = new Tailscale(t.bin, env);
    expect(await ts.status()).toEqual({ running: true, dnsName: 'my-mac.tail1.ts.net' });
    expect(await ts.servedUrl(8787)).toBe('https://my-mac.tail1.ts.net');
    expect(await ts.servedUrl(9999)).toBeUndefined();
    expect(t.calls()).toEqual(['status --json', 'serve status --json', 'serve status --json']);
  });

  posixIt('shares on 443 without a flag, and on another HTTPS port with one', async () => {
    const t = fake(`echo "Available within your tailnet:"; echo; echo "https://my-mac.tail1.ts.net\${PORTSUFFIX}/"`);
    const ts = new Tailscale(t.bin, env);
    expect(await ts.share(8787)).toEqual({ kind: 'shared', url: 'https://my-mac.tail1.ts.net' });
    expect(await ts.share(8787, 8443)).toMatchObject({ kind: 'shared' });
    expect(t.calls()).toEqual(['serve --bg 8787', 'serve --bg --https=8443 8787']);
  });

  posixIt("stops a share that waits for Serve to be turned on, and gives Tailscale's page", async () => {
    const t = fake(
      `echo "Serve is not enabled on your tailnet."; echo "To enable, visit:"; echo "  https://login.tailscale.com/f/serve?node=abc"; sleep 30`,
    );
    const started = Date.now();
    // Enough time for the link to be printed on a busy machine, far less than the 30 s it waits.
    const result = await new Tailscale(t.bin, env, { share: 3000 }).share(8787);
    expect(result).toEqual({ kind: 'needs-approval', link: 'https://login.tailscale.com/f/serve?node=abc' });
    expect(Date.now() - started).toBeLessThan(15_000);
  });

  posixIt('is not running when the command fails or is missing', async () => {
    const t = fake('echo "failed to connect to local tailscaled" >&2; exit 1');
    expect(await new Tailscale(t.bin, env).status()).toEqual({ running: false });
    expect(await new Tailscale(t.bin, env).servedUrl(8787)).toBeUndefined();
    expect(await new Tailscale(join(dir, 'missing'), env).status()).toEqual({ running: false });
    expect(await new Tailscale(join(dir, 'missing'), env).share(8787)).toMatchObject({ kind: 'failed' });
  });
});

describe('persistent Tailscale setup across computer restarts', () => {
  const persistentJson = JSON.stringify({
    TCP: { '443': { HTTPS: true } },
    Web: { 'my-mac.tail1.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8787' } } } },
  });
  const foregroundJson = JSON.stringify({
    Foreground: {
      sess1: {
        TCP: { '443': { HTTPS: true } },
        Web: { 'my-mac.tail1.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8787' } } } },
      },
    },
  });

  it('normalizes valid MagicDNS .ts.net hostnames and rejects schemes, ports, or other domains', () => {
    expect(normalizeTsNetHost(' My-Mac.Tail1234.TS.NET. ')).toBe('my-mac.tail1234.ts.net');
    expect(normalizeTsNetHost('https://my-mac.tail1234.ts.net')).toBeUndefined();
    expect(normalizeTsNetHost('my-mac.tail1234.ts.net:443')).toBeUndefined();
    expect(normalizeTsNetHost('evil.example.com')).toBeUndefined();
    expect(normalizeTsNetHost('')).toBeUndefined();
  });

  it('distinguishes persistent top-level --bg Serve rules from ephemeral Foreground sessions', () => {
    expect(servedUrlState(persistentJson, 8787)).toEqual({ url: 'https://my-mac.tail1.ts.net', persistent: true });
    expect(servedUrlState(foregroundJson, 8787)).toEqual({ url: 'https://my-mac.tail1.ts.net', persistent: false });
    expect(servedUrlState('{}', 8787)).toEqual({ persistent: false });
    // persistentSharePlan upgrades Foreground-only shares to --bg instead of reporting already shared.
    expect(persistentSharePlan(persistentJson, 8787)).toEqual({ kind: 'shared', url: 'https://my-mac.tail1.ts.net' });
    expect(persistentSharePlan(foregroundJson, 8787)).toEqual({ kind: 'share', https: 443 });
    expect(persistentSharePlan(undefined, 8787)).toEqual({ kind: 'unknown' });
    expect(
      persistentSharePlan(JSON.stringify({ TCP: { '443': { HTTP: true }, '8443': { HTTP: true }, '10000': { HTTP: true } } }), 8787),
    ).toEqual({ kind: 'ports-taken' });
  });

  it('requires all four prerequisites for 2-step setup readiness', () => {
    expect(isTailscaleSetupReady({ installed: true, running: true, persistent: true, hostAllowed: true })).toBe(true);
    expect(isTailscaleSetupReady({ installed: false, running: true, persistent: true, hostAllowed: true })).toBe(false);
    expect(isTailscaleSetupReady({ installed: true, running: false, persistent: true, hostAllowed: true })).toBe(false);
    expect(isTailscaleSetupReady({ installed: true, running: true, persistent: false, hostAllowed: true })).toBe(false);
    expect(isTailscaleSetupReady({ installed: true, running: true, persistent: true, hostAllowed: false })).toBe(false);
  });

  it('inspects missing, disconnected, foreground-only, and persistent Tailscale states', async () => {
    expect(await inspectTailscale(undefined, 8787, { openAtLogin: false })).toEqual({
      installed: false,
      running: false,
      persistent: false,
      openAtLogin: false,
    });
    const fgClient: TailscaleClient = {
      status: async () => ({ running: true, dnsName: 'My-Mac.tail1.ts.net.' }),
      serveStatus: async () => foregroundJson,
      share: async () => ({ kind: 'shared' }),
    };
    expect(await inspectTailscale(fgClient, 8787)).toEqual({
      installed: true,
      running: true,
      dnsName: 'my-mac.tail1.ts.net',
      servedUrl: 'https://my-mac.tail1.ts.net',
      persistent: false,
    });
  });

  it('runs persistent --bg setup and verifies post-share persistence across all outcomes', async () => {
    expect(await setupPersistentTailscale(undefined, 8787)).toEqual({ kind: 'missing' });

    const notRunning: TailscaleClient = {
      status: async () => ({ running: false }),
      serveStatus: async () => '{}',
      share: async () => ({ kind: 'shared' }),
    };
    expect(await setupPersistentTailscale(notRunning, 8787)).toEqual({ kind: 'not-running' });

    // Already persistently shared: skips calling share().
    let shareCalls = 0;
    const alreadyPersistent: TailscaleClient = {
      status: async () => ({ running: true, dnsName: 'my-mac.tail1.ts.net' }),
      serveStatus: async () => persistentJson,
      share: async () => {
        shareCalls++;
        return { kind: 'shared' };
      },
    };
    expect(await setupPersistentTailscale(alreadyPersistent, 8787)).toEqual({
      kind: 'ready',
      url: 'https://my-mac.tail1.ts.net',
      dnsName: 'my-mac.tail1.ts.net',
      persistent: true,
    });
    expect(shareCalls).toBe(0);

    // Upgrades foreground-only share to --bg and verifies top-level persistence afterward.
    let phase = 0;
    const upgraded: TailscaleClient = {
      status: async () => ({ running: true, dnsName: 'my-mac.tail1.ts.net' }),
      serveStatus: async () => (phase++ === 0 ? foregroundJson : persistentJson),
      share: async (port, https) => {
        expect([port, https]).toEqual([8787, 443]);
        return { kind: 'shared', url: 'https://my-mac.tail1.ts.net' };
      },
    };
    expect(await setupPersistentTailscale(upgraded, 8787)).toEqual({
      kind: 'ready',
      url: 'https://my-mac.tail1.ts.net',
      dnsName: 'my-mac.tail1.ts.net',
      persistent: true,
    });

    // If post-share status still only shows a foreground rule, reports not-persistent instead of false success.
    const stillForeground: TailscaleClient = {
      status: async () => ({ running: true, dnsName: 'my-mac.tail1.ts.net' }),
      serveStatus: async () => foregroundJson,
      share: async () => ({ kind: 'shared', url: 'https://my-mac.tail1.ts.net' }),
    };
    expect(await setupPersistentTailscale(stillForeground, 8787)).toEqual({
      kind: 'not-persistent',
      output: 'https://my-mac.tail1.ts.net',
    });

    // Propagates needs-approval, access-denied, status-unknown, and ports-taken cleanly.
    const approval: TailscaleClient = {
      status: async () => ({ running: true, dnsName: 'my-mac.tail1.ts.net' }),
      serveStatus: async () => '{}',
      share: async () => ({ kind: 'needs-approval', link: 'https://login.tailscale.com/f/serve?node=1' }),
    };
    expect(await setupPersistentTailscale(approval, 8787)).toEqual({
      kind: 'needs-approval',
      link: 'https://login.tailscale.com/f/serve?node=1',
    });

    const denied: TailscaleClient = {
      status: async () => ({ running: true, dnsName: 'my-mac.tail1.ts.net' }),
      serveStatus: async () => '{}',
      share: async () => ({ kind: 'access-denied', output: 'Access denied' }),
    };
    expect(await setupPersistentTailscale(denied, 8787)).toEqual({ kind: 'access-denied', output: 'Access denied' });

    const unknown: TailscaleClient = {
      status: async () => ({ running: true, dnsName: 'my-mac.tail1.ts.net' }),
      serveStatus: async () => undefined,
      share: async () => ({ kind: 'shared' }),
    };
    expect(await setupPersistentTailscale(unknown, 8787)).toEqual({ kind: 'status-unknown' });
  });
});
