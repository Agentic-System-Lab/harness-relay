import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { rename } from 'node:fs/promises';
import { fileKey } from '../src/server/db';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { ComputerScreenEvent, HandoverPart } from '../src/shared/types';
import { Handovers } from '../src/server/browser/handover';
import {
  cuaEnv,
  cuaFailure,
  cuaHome,
  cuaLogLine,
  cuaRunner,
  DESKTOP_WSL_DOCKER_COMMAND,
  desktopImage,
  lastJson,
  linuxRuntime,
  NO_CONTAINER_ENGINE,
  probeComputerEngine,
  processInGroup,
  PULL_LOG,
  PullProgress,
  removeCuaRuntime,
} from '../src/server/computer/cua';
import { isWsl } from '../src/server/executable';
import { ComputerTokenError } from '../src/server/computer/direct';
import { checkComputerInputs } from '../src/server/computer/input';
import {
  atLeast,
  CUA_MIN_VERSION,
  CUA_VERSION,
  cuaBuild,
  cuaOutdated,
  cuaPreviousFolder,
  findCua,
  installCua,
  parseCuaVersion,
  previousCua,
  rollbackCua,
  uninstallCua,
} from '../src/server/computer/install';
import { InstallError, InstallJob } from '../src/server/cliInstall';
import { publishPortableDirectory } from '../src/server/portableInstall';
import { StdioMcp, toolResult, type McpToolResult } from '../src/server/computer/mcp';
import { CUA_SIZES } from '../src/server/computer/release';
import {
  COMPUTER_HANDOVER_UNASKED,
  COMPUTER_LOOK_FIRST,
  COMPUTER_USER_HAS_IT,
  ComputerService,
  computerHandoverOutcome,
  computerName,
  folderKey,
  imageSize,
  pinnedCopy,
  insideFolder,
  isGuestPath,
  runtimeSummary,
  sandboxState,
  type ComputerMcp,
} from '../src/server/computer/session';
import { computerTools, keysOf } from '../src/server/computer/tools';
import type { GatewayContext } from '../src/server/gateway';
import { withLang } from '../src/server/i18n';
import { lfLines, type SpawnResult } from '../src/server/process';
import { cuaHomeDir } from '../src/server/protect';
import { slow } from './timeouts';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-computer-')));
const ELSEWHERE = join(root, 'elsewhere');
mkdirSync(ELSEWHERE, { recursive: true });
/** The computer of the chats in `root`. */
const NAME = computerName(root, root);
afterAll(() => {
  // The folders are the system's temporary ones: left to it.
});

/** A PNG's first bytes, `w` by `h` (enough for `imageSize()`), as base64. */
function png(w: number, h: number, tag = 0): string {
  const b = Buffer.alloc(40);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  b[30] = tag;
  return b.toString('base64');
}

const ok = (stdout = '', stderr = ''): SpawnResult => ({ code: 0, stdout, stderr, timedOut: false, aborted: false }) as SpawnResult;
const fail = (stderr: string): SpawnResult => ({ code: 1, stdout: '', stderr, timedOut: false, aborted: false }) as SpawnResult;

/** A stand-in for `cua mcp`: records its calls, answers screenshots with a frame. */
class FakeMcp implements ComputerMcp {
  alive = true;
  calls: [string, Record<string, unknown>][] = [];
  frame = 0;
  answer?: (name: string, args: Record<string, unknown>) => McpToolResult | undefined;
  async call(name: string, args: Record<string, unknown>): Promise<McpToolResult> {
    this.calls.push([name, args]);
    const custom = this.answer?.(name, args);
    if (custom) return custom;
    if (name === 'computer_screenshot')
      return { text: '', images: [{ data: png(1200, 750, this.frame++), mimeType: 'image/png' }], isError: false };
    return { text: '{"success":true}', images: [], isError: false };
  }
  close() {
    this.alive = false;
  }
}

function setup(
  o: {
    info?: SpawnResult;
    create?: SpawnResult[];
    dataDir?: string;
    available?: boolean;
    protectedPaths?: string[];
    /** Held before cua answers: a slow step. */
    before?: (args: string[]) => Promise<void> | undefined;
    /** Told of each `sb cp`, before the fake copies. */
    cp?: (args: string[]) => void;
    /** Where the desktop image is recorded as downloaded (a file of this setup's own by default). */
    imageRecord?: string;
    /** The `cua` found (Harness Relay's own, at the version Settings installs, by default). */
    found?: ReturnType<typeof findCua>;
    /** The copy kept to roll back to, and Settings' Roll back to it (none by default). */
    previous?: () => { version: string } | undefined;
    rollback?: (job: InstallJob) => Promise<string>;
    /** The computer beside Harness Relay (`RELAY_COMPUTER`), in place of a computer per folder. */
    direct?: { ref: string; address: string };
  } = {},
) {
  const runs: string[][] = [];
  /** The sandbox each `cua mcp` was started for. */
  const mcpRefs: string[] = [];
  let mcpStarts = 0;
  /** What each `cua mcp` started is told when it exits. */
  const mcpExits: ((why: string) => void)[] = [];
  const creates = [...(o.create ?? [ok('{"status":"ready"}')])];
  const mcp = new FakeMcp();
  const handovers = new Handovers();
  let now = 1_000_000;
  const shots = join(root, 'shots-' + Math.random().toString(36).slice(2));
  const service = new ComputerService({
    run: async (args) => {
      runs.push(args);
      await o.before?.(args);
      if (args[1] === 'cp') o.cp?.(args);
      if (args.includes('info')) return o.info ?? fail('not found: sandbox');
      if (args.includes('create')) return creates.shift() ?? ok();
      if (args.includes('ls'))
        return ok(
          JSON.stringify([
            { name: computerName(o.dataDir ?? root, folderKey(root)), state: 'suspended', status: 'stopped' },
            { name: 'relay-other-x', state: 'running', status: 'ready' },
          ]),
        );
      // A copy out of the computer writes the local file, as cua does.
      if (args[1] === 'cp' && /^(local|direct):/.test(args[2]!)) writeFileSync(args[3]!, 'from the computer');
      if (args.includes('view'))
        return ok(
          JSON.stringify({
            url: `http://127.0.0.1:41234/viewer/#ticket=cua-${args.includes('--view-only') ? 'watch' : 'input'}-1`,
            expires_at_unix: now / 1000 + 1800,
          }),
        );
      if (args.includes('doctor'))
        return ok(JSON.stringify({ backends: [{ backend: 'container', ready: true, detail: 'Docker Engine', missing: [] }] }));
      return ok();
    },
    available: () => o.available ?? true,
    startMcp: async (ref, onExit) => {
      mcpRefs.push(ref);
      mcpStarts++;
      mcpExits.push(onExit);
      mcp.alive = true;
      return mcp;
    },
    found: () => ('found' in o ? o.found : { bin: '/x/cua', version: CUA_VERSION, own: true }),
    previous: o.previous,
    rollback: o.rollback,
    dataDir: o.dataDir ?? root,
    ...(o.direct ? { direct: o.direct } : {}),
    imageRecord: o.imageRecord ?? join(shots, 'cua-image.json'),
    protectedPaths: () => o.protectedPaths ?? [],
    handovers,
    // Every chat in `root` but `elsewhere`, in a folder of its own.
    folderOf: (id) => (id === 'elsewhere' ? ELSEWHERE : root),
    shotsDir: () => shots,
    handoverMs: { start: 5_000, use: 5_000 },
    frameMs: 20,
    idleMs: 60_000,
    removalPollMs: 1,
    now: () => now,
  });
  return {
    service,
    runs,
    mcp,
    handovers,
    shots,
    mcpRefs,
    mcpStarts: () => mcpStarts,
    /** The latest `cua mcp` exits. */
    mcpExit: (why: string) => mcpExits.at(-1)!(why),
    advance: (ms: number) => {
      now += ms;
    },
  };
}

/** The viewer's own script asking its proxy (a link of `viewerLink()`) whether control changed; `visible`: its tab in front. */
async function viewerState(url: string, visible: 0 | 1 = 0): Promise<unknown> {
  const token = new URLSearchParams(new URL(url).hash.slice(1)).get('ticket')!;
  const answer = await fetch(new URL(`/viewer/relay-state?visible=${visible}`, url), {
    headers: { 'x-cua-env-authorization': `Bearer ${token}` },
  });
  return answer.json();
}

function ctx(o: Partial<GatewayContext> = {}): GatewayContext {
  return {
    convId: 'c1',
    agentId: 'a1',
    agentName: 'Claude',
    messageId: 'm1',
    cwd: root,
    permission: 'edit',
    unattended: false,
    signal: new AbortController().signal,
    ...o,
  };
}

describe('installing Cua', () => {
  it('picks the maker’s archive for each system and checks it with a fixed checksum', () => {
    expect(cuaBuild('darwin', 'arm64')).toEqual({
      url: `https://github.com/trycua/cua/releases/download/cua-sdk-v${CUA_VERSION}/cua-cli-${CUA_VERSION}-darwin-arm64.tar.gz`,
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      exe: 'cua',
      size: CUA_SIZES['darwin-arm64'],
    });
    expect(cuaBuild('linux', 'x64')?.url).toMatch(/linux-x64\.tar\.gz$/);
    expect(cuaBuild('win32', 'arm64')).toMatchObject({ exe: 'cua.exe', url: expect.stringMatching(/windows-arm64\.zip$/) });
    expect(cuaBuild('win32', 'ia32')).toBeUndefined();
    expect(cuaBuild('freebsd', 'x64')).toBeUndefined();
    const sums = ['darwin', 'linux', 'win32'].flatMap((p) => ['x64', 'arm64'].map((a) => cuaBuild(p as NodeJS.Platform, a)!.sha256));
    expect(new Set(sums).size).toBe(6);
  });

  it('reads versions and compares them', () => {
    expect(parseCuaVersion('cua 0.31.2\n')).toBe('0.31.2');
    expect(parseCuaVersion('something else')).toBeUndefined();
    expect(atLeast('0.31.2', '0.31.0')).toBe(true);
    expect(atLeast('0.31.0', '0.31.0')).toBe(true);
    expect(atLeast('0.30.9', '0.31.0')).toBe(false);
    expect(atLeast('1.0.0', '0.31.0')).toBe(true);
    expect(atLeast(CUA_VERSION, CUA_MIN_VERSION)).toBe(true);
  });

  it('starts its own copy first, else the user’s own when it is new enough', () => {
    // A Linux computer's paths, on every system the tests run on.
    const folder = '/srv/relay/data/clis/cua';
    const own = '/srv/relay/data/clis/cua/cua';
    const theirs = '/home/u/.local/bin/cua';
    const programs = new Set<string>();
    const probe = (bin: string) => (bin === own ? '0.31.2' : bin === theirs ? version : undefined);
    const version = '0.31.5';
    const find = () =>
      findCua({ env: { PATH: '/usr/bin' }, platform: 'linux', home: '/home/u', folder, hasProgram: (p) => programs.has(p), probe });
    expect(find()).toBeUndefined();
    programs.add(theirs);
    expect(find()).toEqual({ bin: theirs, version: '0.31.5', own: false });
    // An older one on the PATH is too old (and Settings offers its own).
    const older = '/opt/old/cua';
    expect(
      findCua({
        env: { PATH: '/opt/old' },
        platform: 'linux',
        home: '/nobody',
        folder,
        hasProgram: (p) => p === older,
        probe: () => '0.20.0',
      }),
    ).toEqual({ tooOld: true, bin: older, version: '0.20.0' });
    // Its own copy first, beside the user's.
    programs.add(own);
    expect(find()).toEqual({ bin: own, version: '0.31.2', own: true });
  });

  it('is the version the docs and the end-to-end fake name, so that moving it forward moves them too', () => {
    const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
    expect(read('docs/user-guide.md')).toContain(`Cua's own release (${CUA_VERSION})`);
    expect(read('docs/user-guide.md')).toContain(`version ${CUA_MIN_VERSION} or later`);
    expect(read('docs/user-guide.zh-TW.md')).toContain(`Cua 的官方發行版（${CUA_VERSION}）`);
    expect(read('docs/user-guide.zh-TW.md')).toContain(`${CUA_MIN_VERSION} 以上的`);
    for (const doc of ['docs/architecture.md', 'docs/architecture.zh-TW.md']) {
      expect(read(doc)).toContain(`${CUA_VERSION}`);
      expect(read(doc)).toContain(`${CUA_MIN_VERSION}`);
    }
    // The end-to-end tests' fake is Harness Relay's own copy at this version: never outdated there.
    expect(read('e2e/fake-cli/fake-cua.cjs')).toContain(`'cua ${CUA_VERSION}\\n'`);
    expect(read('e2e/specs/computer.spec.ts')).toContain(`Cua ${CUA_VERSION} (installed by Harness Relay)`);
    // Its single executable (Windows) is checked against this version, never one written there.
    expect(read('e2e/support/fake-cli.ts')).toContain('[cua, cuaVersionRe]');
    expect(read('e2e/support/fake-cli.ts')).toContain("new RegExp('^cua ' + CUA_VERSION");
  });

  it('calls its own copy outdated when an older Harness Relay installed it, too old below the minimum; never the user’s own', () => {
    // Another data folder than the test before's: each program's version is asked once (by path and time).
    const folder = '/srv/older/data/clis/cua';
    const own = '/srv/older/data/clis/cua/cua';
    const theirs = '/home/u/.local/bin/cua';
    // Below the minimum, its own copy is too old: not started, and Settings updates it (no fallback to the user's).
    expect(
      findCua({
        env: { PATH: '/usr/bin' },
        platform: 'linux',
        home: '/home/u',
        folder,
        hasProgram: (p) => p === own || p === theirs,
        probe: (bin) => (bin === own ? '0.20.0' : CUA_VERSION),
      }),
    ).toEqual({ tooOld: true, bin: own, version: '0.20.0', own: true });
    expect(cuaOutdated({ tooOld: true, bin: own, version: '0.20.0', own: true })).toBe(true);
    // Older than the version Settings installs, but new enough to start: used, and outdated.
    expect(cuaOutdated({ bin: own, version: '0.0.1', own: true })).toBe(true);
    expect(cuaOutdated({ bin: own, version: CUA_VERSION, own: true })).toBe(false);
    // Newer (a Harness Relay put back to an older version): kept as it is.
    expect(cuaOutdated({ bin: own, version: '99.0.0', own: true })).toBe(false);
    // The user's own is theirs to update, however old.
    expect(cuaOutdated({ bin: theirs, version: '0.0.1', own: false })).toBe(false);
    expect(cuaOutdated({ tooOld: true, bin: theirs, version: '0.20.0' })).toBe(false);
    expect(cuaOutdated(undefined)).toBe(false);
  });
});

describe('installing Cua from Settings', () => {
  it.skipIf(process.platform === 'win32')('downloads, checks and unpacks it into its folder, saying how much is downloaded', async () => {
    const folder = join(root, 'install', 'cua');
    const payload = join(root, 'install-payload');
    mkdirSync(payload, { recursive: true });
    writeFileSync(join(payload, 'cua'), `#!/bin/sh\necho cua ${CUA_VERSION}\n`);
    writeFileSync(join(payload, 'cua-spacesd-linux-aarch64'), 'helper');
    const tarball = execFileSync('tar', ['-czf', '-', '-C', payload, 'cua', 'cua-spacesd-linux-aarch64']);
    const build = { ...cuaBuild('linux', 'arm64')!, sha256: createHash('sha256').update(tarball).digest('hex'), size: tarball.length };
    const run = vi.fn(async (bin: string, args: string[]) => {
      if (bin === 'curl') {
        const out = args[args.indexOf('--output') + 1]!;
        writeFileSync(out, tarball.subarray(0, 10));
        await new Promise((r) => setTimeout(r, 700));
        writeFileSync(out, tarball);
      } else execFileSync(bin, args);
      return true;
    });
    const job = new InstallJob();
    const seen: (number | undefined)[] = [];
    const progress = job.progress.bind(job);
    job.progress = (done, total) => {
      seen.push(done);
      progress(done, total);
    };
    await installCua(job, { build, folder, tool: (n) => n, run, probe: async () => true });
    expect(readFileSync(join(folder, 'cua-spacesd-linux-aarch64'), 'utf8')).toBe('helper');
    expect(job.view().progress).toEqual({ done: tarball.length, total: tarball.length });
    expect(seen).toContain(10);
    expect(job.view().log).toContain('Cua ' + CUA_VERSION);
  });
});

/** A `cua` that says its version, as a script (macOS and Linux). */
function putCua(folder: string, version: string): void {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'cua'), `#!/bin/sh\necho cua ${version}\n`, { mode: 0o755 });
}

/** Cua's release as a stand-in archive of `cua` at `version`, and the commands that download and unpack it. */
function standInRelease(version = CUA_VERSION) {
  const payload = mkdtempSync(join(root, 'payload-'));
  putCua(payload, version);
  const tarball = execFileSync('tar', ['-czf', '-', '-C', payload, 'cua']);
  const build = { ...cuaBuild('linux', 'arm64')!, sha256: createHash('sha256').update(tarball).digest('hex'), size: tarball.length };
  const run = async (bin: string, args: string[]) => {
    if (bin === 'curl') writeFileSync(args[args.indexOf('--output') + 1]!, tarball);
    else execFileSync(bin, args);
    return true;
  };
  return { build, run, tool: (n: string) => n, probe: async () => true };
}

const versionOf = (folder: string) => readFileSync(join(folder, 'cua'), 'utf8').trim().split(' ').at(-1);

describe.skipIf(process.platform === 'win32')('keeping the copy an update replaced, and rolling back to it', () => {
  it('keeps the copy an update replaced beside the new one, over the one kept before, and says so', async () => {
    const folder = join(root, 'keep', 'cua');
    putCua(folder, '0.31.0');
    putCua(cuaPreviousFolder(folder), '0.31.1');
    const job = new InstallJob();
    await withLang('en', () => installCua(job, { folder, ...standInRelease() }));
    expect(versionOf(folder)).toBe(CUA_VERSION);
    expect(versionOf(cuaPreviousFolder(folder))).toBe('0.31.0');
    expect(job.view().log).toContain(`Kept Cua 0.31.0 in ${cuaPreviousFolder(folder)}`);
    expect(previousCua(folder)).toEqual({ version: '0.31.0' });
    // Nothing else left beside them: no download, no copy on its way.
    expect(readdirSync(dirname(folder)).sort()).toEqual(['cua', 'cua.previous']);
  });

  // Root writes through any file mode: tried as another user.
  it.skipIf(process.getuid?.() === 0)(
    'keeps nothing it cannot vouch for: what is left of a copy kept before that could not be deleted is never offered',
    async () => {
      const folder = join(root, 'keep-locked', 'cua');
      putCua(folder, '0.31.0');
      putCua(cuaPreviousFolder(folder), '0.31.1');
      // The copy kept before cannot be written: neither deleted nor moved aside, its `cua` (0.31.1) stays.
      chmodSync(cuaPreviousFolder(folder), 0o555);
      try {
        const job = new InstallJob();
        await withLang('en', () => installCua(job, { folder, ...standInRelease() }));
        // The update stands, says it kept nothing, and offers no rollback to what is left.
        expect(versionOf(folder)).toBe(CUA_VERSION);
        expect(job.view().log).not.toContain('Kept Cua');
        expect(previousCua(folder)).toBeUndefined();
        await withLang('en', async () => expect(rollbackCua(new InstallJob(), folder)).rejects.toThrow('No earlier copy of Cua is kept'));
      } finally {
        chmodSync(cuaPreviousFolder(folder), 0o755);
      }
      // Remove Cua clears it, and its mark.
      await uninstallCua(folder, () => undefined);
      expect(readdirSync(dirname(folder))).toEqual([]);
      // A later update keeps the copy it replaces again.
      putCua(folder, '0.31.0');
      await installCua(new InstallJob(), { folder, ...standInRelease() });
      expect(previousCua(folder)).toEqual({ version: '0.31.0' });
    },
  );

  it('keeps none over a copy the computer tools cannot start, and a first install deletes one kept before', async () => {
    const old = join(root, 'too-old', 'cua');
    putCua(old, '0.20.0');
    putCua(cuaPreviousFolder(old), '0.31.0');
    await installCua(new InstallJob(), { folder: old, ...standInRelease() });
    expect(versionOf(old)).toBe(CUA_VERSION);
    expect(existsSync(cuaPreviousFolder(old))).toBe(false);
    const fresh = join(root, 'fresh', 'cua');
    putCua(cuaPreviousFolder(fresh), '0.31.0');
    await installCua(new InstallJob(), { folder: fresh, ...standInRelease() });
    expect(existsSync(cuaPreviousFolder(fresh))).toBe(false);
    expect(previousCua(fresh)).toBeUndefined();
  });

  it('offers to roll back only to a copy kept that starts, is new enough and is another version than the one in place', () => {
    const folder = join(root, 'offered', 'cua');
    putCua(folder, CUA_VERSION);
    expect(previousCua(folder)).toBeUndefined();
    putCua(cuaPreviousFolder(folder), CUA_VERSION);
    expect(previousCua(folder)).toBeUndefined();
    const older = join(root, 'offered-older', 'cua');
    putCua(older, CUA_VERSION);
    putCua(cuaPreviousFolder(older), '0.20.0');
    expect(previousCua(older)).toBeUndefined();
    // One that does not say its version does not start.
    const broken = join(root, 'offered-broken', 'cua');
    putCua(broken, CUA_VERSION);
    mkdirSync(cuaPreviousFolder(broken), { recursive: true });
    writeFileSync(join(cuaPreviousFolder(broken), 'cua'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    expect(previousCua(broken)).toBeUndefined();
    // The copy in place not starting at all is no reason to keep from rolling back.
    const gone = join(root, 'offered-gone', 'cua');
    mkdirSync(gone, { recursive: true });
    putCua(cuaPreviousFolder(gone), '0.31.0');
    expect(previousCua(gone)).toEqual({ version: '0.31.0' });
  });

  it('rolls back: the copy kept goes back in place, the newer one is deleted, and nothing is kept after', async () => {
    const folder = join(root, 'rollback', 'cua');
    putCua(folder, CUA_VERSION);
    writeFileSync(join(folder, 'cua-spacesd-linux-aarch64'), 'new helper');
    putCua(cuaPreviousFolder(folder), '0.31.0');
    writeFileSync(join(cuaPreviousFolder(folder), 'cua-spacesd-linux-aarch64'), 'old helper');
    const job = new InstallJob();
    expect(await withLang('en', () => rollbackCua(job, folder))).toBe('0.31.0');
    expect(versionOf(folder)).toBe('0.31.0');
    expect(readFileSync(join(folder, 'cua-spacesd-linux-aarch64'), 'utf8')).toBe('old helper');
    expect(readdirSync(dirname(folder))).toEqual(['cua']);
    expect(previousCua(folder)).toBeUndefined();
    expect(job.view().log).toContain('Putting Cua 0.31.0 back in place');
    // Nothing kept: nothing to roll back to.
    await expect(withLang('en', () => rollbackCua(new InstallJob(), folder))).rejects.toThrow(
      'No earlier copy of Cua is kept to roll back to.',
    );
  });

  it('leaves both copies where they were when the swap fails, or the rollback was stopped before it', async () => {
    const folder = join(root, 'rollback-fails', 'cua');
    putCua(folder, CUA_VERSION);
    putCua(cuaPreviousFolder(folder), '0.31.0');
    let moves = 0;
    // The kept copy taken aside, the one in place moved off: the kept copy refuses to go in its place.
    const move = async (from: string, to: string) => {
      if (++moves === 3) throw new Error('EBUSY: the folder is in use');
      await rename(from, to);
    };
    await expect(rollbackCua(new InstallJob(), folder, move)).rejects.toThrow('EBUSY');
    expect(versionOf(folder)).toBe(CUA_VERSION);
    expect(versionOf(cuaPreviousFolder(folder))).toBe('0.31.0');
    expect(readdirSync(dirname(folder)).sort()).toEqual(['cua', 'cua.previous']);
    const stopped = new InstallJob();
    stopped.abort.abort();
    await expect(rollbackCua(stopped, folder)).rejects.toThrow();
    expect(readdirSync(dirname(folder)).sort()).toEqual(['cua', 'cua.previous']);
  });
});

describe('putting a new copy in place', () => {
  const dir = (name: string, file: string) => {
    const at = join(root, 'publish', name);
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, 'file'), file);
    return at;
  };
  it('deletes the copy it replaced, or keeps it where it is told, over the one kept there before', async () => {
    const target = dir('target', 'old');
    await publishPortableDirectory(dir('staged-1/runtime', 'new'), target, new AbortController().signal);
    expect(readFileSync(join(target, 'file'), 'utf8')).toBe('new');
    expect(existsSync(join(root, 'publish', 'staged-1-previous'))).toBe(false);
    const keep = dir('kept', 'kept before');
    await publishPortableDirectory(dir('staged-2/runtime', 'newer'), target, new AbortController().signal, rename, keep);
    expect(readFileSync(join(target, 'file'), 'utf8')).toBe('newer');
    expect(readFileSync(join(keep, 'file'), 'utf8')).toBe('new');
  });

  it('deletes the copy it replaced when it cannot keep it: the new one stands', async () => {
    const target = dir('target-2', 'old');
    const keep = join(root, 'publish', 'kept-2');
    const move = async (from: string, to: string) => {
      if (to === keep) throw new Error('EPERM');
      await rename(from, to);
    };
    await publishPortableDirectory(dir('staged-3/runtime', 'new'), target, new AbortController().signal, move, keep);
    expect(readFileSync(join(target, 'file'), 'utf8')).toBe('new');
    expect(existsSync(keep)).toBe(false);
    expect(existsSync(join(root, 'publish', 'staged-3-previous'))).toBe(false);
  });
});

describe('removing Cua’s program', () => {
  it('deletes the copy kept to roll back to with its own', async () => {
    const folder = join(root, 'uninstall-kept', 'cua');
    for (const at of [folder, cuaPreviousFolder(folder), join(dirname(folder), 'cua-rollback-x1', 'runtime')]) {
      mkdirSync(at, { recursive: true });
      writeFileSync(join(at, process.platform === 'win32' ? 'cua.exe' : 'cua'), 'x');
    }
    // Another program's folder beside them stays.
    mkdirSync(join(dirname(folder), 'gh'));
    expect(await uninstallCua(folder, () => undefined)).toEqual({ removed: true });
    expect(readdirSync(dirname(folder))).toEqual(['gh']);
  });

  it('deletes its own copy, never the user’s own', async () => {
    const folder = join(root, 'uninstall', 'cua');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, process.platform === 'win32' ? 'cua.exe' : 'cua'), 'x');
    expect(await uninstallCua(folder, () => undefined)).toEqual({ removed: true });
    expect(existsSync(folder)).toBe(false);
    expect(await uninstallCua(folder, () => ({ bin: '/home/u/.local/bin/cua', version: '0.31.2', own: false }))).toEqual({
      kept: '/home/u/.local/bin/cua',
    });
    expect(await uninstallCua(folder, () => undefined)).toBeUndefined();
  });
});

describe('removing Cua’s own Linux runtime', () => {
  it('stops and deletes its VM with Cua’s own limactl, then its folder; nothing where there is none', async () => {
    const home = join(root, 'runtime-home');
    const dir = join(home, 'runtimes', 'linux');
    const limactl = join(dir, 'colima-0.10.3-lima-2.2.0', 'lima', 'bin', 'limactl');
    mkdirSync(dirname(limactl), { recursive: true });
    writeFileSync(limactl, '');
    mkdirSync(join(dir, 'vm', '_lima', 'colima-cua'), { recursive: true });
    const calls: { bin: string; args: string[]; lima?: string }[] = [];
    const run = async (bin: string, args: string[], env: NodeJS.ProcessEnv) => {
      calls.push({ bin, args, lima: env.LIMA_HOME });
      return args[0] === 'list' ? ok(JSON.stringify({ name: 'colima-cua', status: 'Running' }) + '\n') : ok();
    };
    expect(await removeCuaRuntime({ home, platform: 'darwin', run })).toBe('removed');
    expect(calls.map((c) => c.args.join(' '))).toEqual(['list --json', 'stop --force colima-cua', 'delete --force colima-cua']);
    expect(calls.every((c) => c.bin === limactl && c.lima === join(dir, 'vm', '_lima'))).toBe(true);
    expect(existsSync(dir)).toBe(false);
    expect(await removeCuaRuntime({ home, platform: 'darwin', run })).toBe('none');
    // A VM that could not be deleted keeps its folder.
    mkdirSync(dirname(limactl), { recursive: true });
    writeFileSync(limactl, '');
    mkdirSync(join(dir, 'vm', '_lima'), { recursive: true });
    const stuck = async (_bin: string, args: string[]) =>
      args[0] === 'list' ? ok('{"name":"colima-cua"}\n') : args[0] === 'delete' ? fail('busy') : ok();
    await expect(removeCuaRuntime({ home, platform: 'darwin', run: stuck })).rejects.toThrow(/could not be deleted/);
    expect(existsSync(dir)).toBe(true);
    // On Windows, its WSL distribution stays.
    expect(await removeCuaRuntime({ home, platform: 'win32', run })).toBe('kept-wsl');
  });

  it('on Linux, takes Cua’s helper and images out of Docker once none of its sandboxes is there', async () => {
    const home = join(root, 'runtime-linux');
    const calls: string[] = [];
    let containers = 'cua-runsc-helper\thelper\n';
    const run = async (bin: string, args: string[]) => {
      calls.push([bin, ...args].join(' '));
      if (args[0] === 'ps') return ok(containers);
      // Cua pulls its desktop image by digest (no tag); its helper has one.
      if (args[0] === 'images')
        return ok(
          'ghcr.io/trycua/linux\t<none>\tsha256:3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c\ncua-vmm/helper\t1\t<none>\nubuntu\t24.04\tsha256:abababababababababababababababababababababababababababababababab\n',
        );
      return ok();
    };
    expect(await removeCuaRuntime({ home, platform: 'linux', run })).toBe('removed');
    expect(calls).toEqual([
      expect.stringMatching(/^docker ps -a --filter label=ai\.cua\.managed=true/),
      'docker rm --force cua-runsc-helper',
      expect.stringMatching(/^docker images/),
      'docker rmi ghcr.io/trycua/linux@sha256:3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c',
      'docker rmi cua-vmm/helper:1',
    ]);
    // A sandbox of Cua's still there (another Cua home's): nothing goes.
    calls.length = 0;
    containers = 'cua-runsc-helper\thelper\nrelay-x\tsandbox\n';
    expect(await removeCuaRuntime({ home, platform: 'linux', run })).toBe('kept-docker');
    expect(calls).toHaveLength(1);
    // An image a container still uses: Docker refuses it, and that is said.
    containers = '';
    const inUse = async (bin: string, args: string[]) =>
      args[0] === 'images'
        ? ok('ghcr.io/trycua/linux\t24.04\t<none>\n')
        : args[0] === 'rmi'
          ? fail('image is being used by container x')
          : ok('');
    await expect(removeCuaRuntime({ home, platform: 'linux', run: inUse })).rejects.toThrow(/being used/);
    // Without Docker (Podman): nothing.
    expect(
      await removeCuaRuntime({
        home,
        platform: 'linux',
        run: async () => {
          throw new Error('spawn docker ENOENT');
        },
      }),
    ).toBe('none');
  });
});

describe('running cua', () => {
  it('gives cua only what it needs of the environment, its own home and its telemetry off', () => {
    const source = {
      PATH: '/usr/bin',
      HOME: '/home/u',
      DOCKER_HOST: 'unix:///run/docker.sock',
      ANTHROPIC_API_KEY: 'sk-secret',
      AWS_SECRET_ACCESS_KEY: 'aws',
      GH_TOKEN: 'gh',
      CUA_SANDBOX: 'someone-elses',
    };
    const env = cuaEnv(source, 'linux', '/usr/bin:/usr/local/bin');
    expect(env).toMatchObject({
      PATH: '/usr/bin:/usr/local/bin',
      HOME: '/home/u',
      DOCKER_HOST: 'unix:///run/docker.sock',
      DO_NOT_TRACK: '1',
      CUA_TELEMETRY: '0',
    });
    expect(env.CUA_HOME).toBe(join('/home/u', '.cua'));
    for (const key of ['ANTHROPIC_API_KEY', 'AWS_SECRET_ACCESS_KEY', 'GH_TOKEN', 'CUA_SANDBOX', 'CUA_RUNTIME_LINUX'])
      expect(env[key]).toBeUndefined();
    expect(cuaEnv(source, 'darwin', '/usr/bin').CUA_RUNTIME_LINUX).toBe('builtin');
    expect(cuaEnv(source, 'win32', 'C:\\Windows').CUA_RUNTIME_LINUX).toBe('builtin');
    expect(cuaEnv({ ...source, CUA_RUNTIME_LINUX: 'system', CUA_HOME: '/c' }, 'darwin', '/usr/bin')).toMatchObject({
      CUA_RUNTIME_LINUX: 'system',
      CUA_HOME: '/c',
    });
    expect(linuxRuntime({}, 'linux')).toBeUndefined();
    // Settings' protected reads follow the same home.
    expect(cuaHomeDir({ CUA_HOME: '/c' }, '/home/u')).toBe(cuaHome({ CUA_HOME: '/c' }, '/home/u'));
    expect(cuaHomeDir({}, '/home/u')).toBe(cuaHome({}, '/home/u'));
  });

  it('reads cua’s JSON and says why it failed in its own words', () => {
    expect(lastJson('{"a":1}')).toEqual({ a: 1 });
    expect(lastJson('progress\n{"b":2}\n')).toEqual({ b: 2 });
    expect(lastJson('[1]')).toEqual([1]);
    expect(lastJson('nothing')).toBeUndefined();
    const why = cuaFailure(
      {
        code: 1,
        stdout: '',
        stderr: '\x1b[2m2026-11-27T14:19:44Z\x1b[0m \x1b[33m WARN\x1b[0m noise\ncua: local runtime: it broke\n',
        timedOut: false,
        aborted: false,
      },
      'Could not make the computer',
    );
    expect(why).toBe('Could not make the computer: cua: local runtime: it broke');
    expect(cuaFailure({ code: null, stdout: '', stderr: '', timedOut: true, aborted: false }, 'X')).toBe('X: it did not finish in time');
  });

  it('reads what doctor says of where Linux computers run', () => {
    const doctor = {
      backends: [
        { backend: 'container', ready: false, detail: 'no engine', missing: ['docker'] },
        { backend: 'managed', ready: false, provisionable: true, detail: 'built-in Linux runtime, set up on first use, about 455 MB' },
      ],
    };
    expect(runtimeSummary(doctor, 'builtin')).toEqual({ ready: true, detail: 'built-in Linux runtime, set up on first use, about 455 MB' });
    expect(runtimeSummary(doctor, undefined)).toEqual({ ready: false, detail: 'no engine (missing: docker)' });
    expect(runtimeSummary({}, undefined)).toBeUndefined();
    expect(runtimeSummary({ backends: [] }, 'builtin')).toMatchObject({ ready: false });
  });
});

describe('the computer MCP client', () => {
  it('reads a tool result’s text and images', () => {
    expect(
      toolResult({
        content: [
          { type: 'text', text: 'a' },
          { type: 'image', data: 'AAA', mimeType: 'image/png' },
          { type: 'audio', data: 'x' },
          { type: 'text', text: 'b' },
        ],
        isError: true,
      }),
    ).toEqual({ text: 'a\nb', images: [{ data: 'AAA', mimeType: 'image/png' }], isError: true });
    expect(toolResult(undefined)).toEqual({ text: '', images: [], isError: false });
  });

  it('starts a stdio MCP server, initializes it, lists its tools and calls them; a server that exits fails its calls', async () => {
    const script = join(root, 'fake-mcp.cjs');
    writeFileSync(
      script,
      `let buf='';process.stdin.on('data',d=>{buf+=d;let i;while((i=buf.indexOf('\\n'))>=0){const line=buf.slice(0,i);buf=buf.slice(i+1);const m=JSON.parse(line);
if(m.method==='initialize')out(m.id,{protocolVersion:m.params.protocolVersion,capabilities:{},serverInfo:{name:'fake',version:'1'}});
else if(m.method==='tools/list')out(m.id,{tools:[{name:'computer_screenshot'},{name:'computer_click'}]});
else if(m.method==='tools/call'&&m.params.name==='computer_click')out(m.id,{content:[{type:'text',text:'clicked '+m.params.arguments.x}]});
else if(m.method==='tools/call'&&m.params.name==='boom')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,error:{code:-32000,message:'boom'}})+'\\n');
else if(m.method==='tools/call'&&m.params.name==='exit')process.exit(3);}});
function out(id,result){process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\\n');}`,
    );
    const exits: string[] = [];
    const mcp = await StdioMcp.start({
      bin: process.execPath,
      args: [script],
      env: { PATH: process.env.PATH },
      cwd: root,
      onExit: (why) => exits.push(why),
    });
    expect([...mcp.tools]).toEqual(['computer_screenshot', 'computer_click']);
    expect(await mcp.call('computer_click', { x: 5 }, { timeoutMs: slow(5000) })).toEqual({
      text: 'clicked 5',
      images: [],
      isError: false,
    });
    expect(await mcp.call('boom', {}, { timeoutMs: slow(5000) })).toMatchObject({ isError: true, text: expect.stringContaining('boom') });
    await expect(mcp.call('exit', {}, { timeoutMs: slow(5000) })).rejects.toThrow();
    await vi.waitFor(() => expect(exits).toHaveLength(1));
    expect(mcp.alive).toBe(false);
    mcp.close();
  });

  it('refuses a server that does not answer initialize in time', async () => {
    const script = join(root, 'silent-mcp.cjs');
    writeFileSync(script, `process.stdin.resume();`);
    await expect(
      StdioMcp.start({ bin: process.execPath, args: [script], env: { PATH: process.env.PATH }, cwd: root, startMs: 300 }),
    ).rejects.toThrow(/did not start in time/);
  });
});

describe('the chat’s computer', () => {
  it('names a computer by the data folder and the conversation, apart from another server’s', () => {
    expect(computerName('/data/a', 'c1')).toMatch(/^relay-[0-9a-f]{6}-[0-9a-f]{12}$/);
    expect(computerName('/data/a', 'c1')).toBe(computerName('/data/a', 'c1'));
    expect(computerName('/data/a', 'c1')).not.toBe(computerName('/data/b', 'c1'));
    expect(computerName('/data/a', 'c1')).not.toBe(computerName('/data/a', 'c2'));
    expect(sandboxState({ state: 'running', status: 'ready' })).toBe('running');
    expect(sandboxState({ state: 'suspended', status: 'stopped' })).toBe('suspended');
    expect(sandboxState({ state: 'exited' })).toBe('stopped');
    expect(sandboxState(undefined)).toBeUndefined();
    expect(imageSize(png(1200, 750))).toEqual({ width: 1200, height: 750 });
    // A JPEG's, past its first segments.
    const jpeg = Buffer.from([
      ...[0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10],
      ...Array<number>(14).fill(0),
      ...[0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0xee, 0x04, 0xb0, 0x03],
      ...Array<number>(9).fill(0),
    ]);
    expect(imageSize(jpeg.toString('base64'))).toEqual({ width: 1200, height: 750 });
    expect(imageSize(Buffer.from('not an image').toString('base64'))).toBeUndefined();
    expect(imageSize(Buffer.from('GIF89a........................').toString('base64'))).toBeUndefined();
  });

  it('is made at its first use, a screenshot saved for the chat and shown to the panel', async () => {
    const { service, runs, mcp, shots } = setup();
    const events: ComputerScreenEvent[] = [];
    service.watch('c1', (e) => events.push(e));
    const r = await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    expect(runs[0]).toEqual(['--json', 'sb', 'info', 'local:' + NAME]);
    expect(runs[1]).toEqual(['--json', 'sb', 'create', 'linux', '--name', NAME, '--wait', 'desktop']);
    expect(r.images).toHaveLength(1);
    expect(r.text).toMatch(/1200×750 pixels/);
    expect(service.view('c1').recent[0]).toMatchObject({ who: 'relay' });
    const path = /Saved the screenshot as (.+?\.png)/.exec(r.text)![1]!;
    expect(path.startsWith(shots)).toBe(true);
    expect(readFileSync(path).subarray(1, 4).toString('latin1')).toBe('PNG');
    expect(service.view('c1')).toMatchObject({ status: 'ready', control: 'agents', available: true });
    expect(events.some((e) => e.type === 'state' && e.view.status === 'starting')).toBe(true);
    expect(events.some((e) => e.type === 'frame' && e.width === 1200)).toBe(true);
    // The panel takes frames of its own while someone watches.
    await vi.waitFor(() => expect(mcp.calls.filter(([n]) => n === 'computer_screenshot').length).toBeGreaterThan(1));
    await service.shutdown();
  });

  it('goes on starting in the background, whatever the agent’s call does: it is told to look again', async () => {
    let finish!: () => void;
    const slowCreate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const runs: string[][] = [];
    const service = new ComputerService({
      run: async (args, o) => {
        runs.push(args);
        if (args.includes('info')) return fail('not found');
        if (args.includes('create')) {
          await slowCreate;
          return o.signal?.aborted ? { ...fail(''), aborted: true } : ok();
        }
        return ok();
      },
      available: () => true,
      startMcp: async () => new FakeMcp(),
      dataDir: root,
      handovers: new Handovers(),
      shotsDir: () => join(root, 'shots-bg'),
      readyMs: 50,
    });
    const turn = new AbortController();
    const r = await service.call(ctx({ signal: turn.signal }), 'computer_screenshot', {}, 'screenshot');
    expect(r).toMatchObject({ isError: true, text: expect.stringMatching(/still starting/) });
    expect(service.view('c1')).toMatchObject({ status: 'starting', startedAt: expect.any(Number) });
    // The turn ends; the start goes on.
    turn.abort();
    const late = service.call(ctx({ signal: turn.signal }), 'computer_screenshot', {}, 'screenshot');
    await expect(late).rejects.toThrow(/turn ended/);
    finish();
    await vi.waitFor(() => expect(service.view('c1').status).toBe('ready'));
    expect(runs.filter((a) => a.includes('create'))).toHaveLength(1);
    expect((await service.call(ctx(), 'computer_screenshot', {}, 'screenshot')).images).toHaveLength(1);
    await service.shutdown();
  });

  it('wakes a suspended computer and restarts a stopped one, without making another', async () => {
    const suspended = setup({ info: ok('{"state":"suspended","status":"stopped"}') });
    await suspended.service.call(ctx(), 'computer_click', { x: 1, y: 2 }, 'click');
    expect(suspended.runs.map((r) => r.slice(0, 3).join(' '))).toEqual(['--json sb info', 'sb resume local:' + NAME]);
    const stopped = setup({ info: ok('{"state":"exited","status":"stopped"}') });
    await stopped.service.call(ctx(), 'computer_click', { x: 1, y: 2 }, 'click');
    expect(stopped.runs[1]!.slice(0, 2)).toEqual(['sb', 'restart']);
    await suspended.service.shutdown();
    await stopped.service.shutdown();
  });

  it('tries runc once when gVisor cannot start the image, and says so; another failure is the computer’s error', async () => {
    const { service, runs } = setup({
      create: [fail("cua: local runtime: container 'x' exited right after start (status Stopped)"), ok()],
    });
    await service.call(ctx(), 'computer_click', { x: 1, y: 2 }, 'click');
    expect(runs.filter((r) => r.includes('create')).map((r) => r.includes('runc'))).toEqual([false, true]);
    expect(
      service
        .view('c1')
        .recent.map((a) => a.what)
        .join(' '),
    ).toMatch(/runc/);
    const bridge = setup({
      create: [
        fail("cua: local runtime: [local] container engine: could not find the bridge port of container x on the engine's host:"),
        ok(),
      ],
    });
    await bridge.service.call(ctx(), 'computer_click', { x: 1, y: 2 }, 'click');
    expect(bridge.runs.filter((r) => r.includes('create'))).toHaveLength(2);
    await bridge.service.shutdown();
    // Another failure that names the runtime is not gVisor's: no runc for it.
    const named = setup({ create: [fail('cua: pull ghcr.io/trycua/linux:24.04 (runtime runsc): network unreachable')] });
    await expect(named.service.call(ctx(), 'computer_click', { x: 1, y: 2 }, 'click')).rejects.toThrow(/network unreachable/);
    expect(named.runs.filter((r) => r.includes('create'))).toHaveLength(1);
    await named.service.shutdown();
    const broken = setup({ create: [fail('cua: local runtime: no container engine')] });
    await expect(broken.service.call(ctx(), 'computer_click', { x: 1, y: 2 }, 'click')).rejects.toThrow(/no container engine/);
    expect(broken.service.view('c1')).toMatchObject({ status: 'failed', error: expect.stringContaining('no container engine') });
    await service.shutdown();
  });

  it('refuses the agents while the user has control, and their input until they looked again after', async () => {
    const { service, mcp } = setup();
    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    service.takeControl('c1');
    expect(service.view('c1').control).toBe('user');
    expect(await service.call(ctx(), 'computer_screenshot', {}, 'screenshot')).toEqual({ text: COMPUTER_USER_HAS_IT, isError: true });
    expect(await service.call(ctx(), 'computer_click', { x: 1, y: 1 }, 'click')).toEqual({ text: COMPUTER_USER_HAS_IT, isError: true });
    // The user's own input goes through, at the screen's pixels.
    expect(
      await service.input('c1', [
        { type: 'click', x: 0.5, y: 1 },
        { type: 'key', keys: 'ctrl+l' },
        { type: 'key', keys: 'enter' },
        { type: 'text', text: 'hi' },
      ]),
    ).toBe(true);
    expect(mcp.calls.slice(-4)).toEqual([
      ['computer_click', { x: 600, y: 749 }],
      ['computer_hotkey', { keys: 'ctrl+l' }],
      ['computer_key', { key: 'enter' }],
      ['computer_type', { text: 'hi' }],
    ]);
    service.handBack('c1');
    expect(service.view('c1').control).toBe('agents');
    expect(await service.input('c1', [{ type: 'text', text: 'late' }])).toBe(false);
    expect(await service.call(ctx(), 'computer_click', { x: 1, y: 1 }, 'click')).toEqual({ text: COMPUTER_LOOK_FIRST, isError: true });
    // Another agent that never looked is held back too; one that looks may act.
    expect(await service.call(ctx({ agentId: 'a2' }), 'computer_type', { text: 'x' }, 'type')).toEqual({
      text: COMPUTER_LOOK_FIRST,
      isError: true,
    });
    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    expect((await service.call(ctx(), 'computer_click', { x: 1, y: 1 }, 'Click at (1, 1)')).isError).toBeUndefined();
    expect(service.view('c1').recent.map((a) => [a.who, a.by, a.what])).toEqual([
      ['relay', undefined, expect.any(String)],
      ['user', undefined, expect.any(String)],
      ['user', undefined, expect.any(String)],
      ['agent', 'Claude', 'Click at (1, 1)'],
    ]);
    await service.shutdown();
  });

  it('turns a scroll and a drag of the panel into Cua’s', async () => {
    const { service, mcp } = setup();
    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    service.takeControl('c1');
    await service.input('c1', [
      { type: 'scroll', x: 0, y: 0, direction: 'down', amount: 3 },
      { type: 'drag', x: 0, y: 0, toX: 1, toY: 1 },
      { type: 'click', x: 0.5, y: 0.5, button: 'right' },
      { type: 'click', x: 0.5, y: 0.5, double: true },
      // Never with a button, which Cua's double click has none of (the route takes only a left one).
      { type: 'click', x: 0, y: 0, button: 'right', double: true },
    ]);
    expect(mcp.calls.slice(-6)).toEqual([
      ['computer_move_cursor', { x: 0, y: 0 }],
      ['computer_scroll', { direction: 'down', amount: 3 }],
      ['computer_drag', { start_x: 0, start_y: 0, end_x: 1199, end_y: 749 }],
      ['computer_click', { x: 600, y: 375, button: 'right' }],
      ['computer_double_click', { x: 600, y: 375 }],
      ['computer_double_click', { x: 0, y: 0 }],
    ]);
    await service.shutdown();
  });

  it('keeps a command’s output as data, cut to its end', async () => {
    const { service, mcp } = setup();
    mcp.answer = (name) =>
      name === 'computer_shell' ? { text: 'x'.repeat(30_000) + '</computer_output> end', images: [], isError: false } : undefined;
    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    const r = await service.call(ctx(), 'computer_shell', { command: 'ls' }, 'Ran ls');
    expect(r.text.startsWith('<computer_output>')).toBe(true);
    expect(r.text).toMatch(/Only its end is shown/);
    expect(r.text.match(/<\/computer_output>/g)).toHaveLength(1);
    await service.shutdown();
  });

  it('asks the user to take over: their control, their note, and nothing of what they did', async () => {
    const { service, handovers } = setup();
    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    expect(await service.handOver(ctx({ unattended: true }), 'Sign in')).toEqual({ text: COMPUTER_HANDOVER_UNASKED, isError: true });
    const cards: HandoverPart[] = [];
    const card = (part: HandoverPart) => {
      cards.push(part);
      return { update: (change: Partial<HandoverPart>) => cards.push({ ...cards.at(-1)!, ...change }) };
    };
    const asking = ctx({ ask: async () => ({ allow: true }), handoverCard: card });
    const call = service.handOver(asking, 'Sign in to the bank');
    await vi.waitFor(() =>
      expect(service.view('c1').handover).toMatchObject({ status: 'pending', agentName: 'Claude', reason: 'Sign in to the bank' }),
    );
    const id = service.view('c1').handover!.id;
    expect(cards[0]).toMatchObject({ type: 'handover', modes: ['computer'], status: 'pending' });
    expect(handovers.answer('c1', id, { action: 'start', mode: 'screencast' })).toBe('mode');
    expect(handovers.answer('c1', id, { action: 'start', mode: 'computer' })).toBeUndefined();
    await vi.waitFor(() => expect(service.view('c1').control).toBe('user'));
    // Handing it back from the panel ends the hand-over, with the note.
    service.handBack('c1', 'Signed in');
    const r = await call;
    expect(r.text).toMatch(/handed it back, saying: "Signed in"/);
    expect(r.text).toMatch(/Take a screenshot/);
    expect(cards.at(-1)).toMatchObject({ status: 'done', note: 'Signed in' });
    expect(service.view('c1')).toMatchObject({ control: 'agents' });
    expect(service.view('c1').handover).toBeUndefined();
    expect(await service.call(ctx(), 'computer_click', { x: 1, y: 1 }, 'click')).toEqual({ text: COMPUTER_LOOK_FIRST, isError: true });

    // Declined.
    const second = service.handOver(asking, 'A CAPTCHA');
    await vi.waitFor(() => expect(service.view('c1').handover).toBeDefined());
    handovers.answer('c1', service.view('c1').handover!.id, { action: 'cancel', note: 'not now' });
    expect(await second).toEqual({ text: 'The user declined to take over the computer, saying: "not now".', isError: true });
    await service.shutdown();
  });

  it('says how a hand-over ended by itself', () => {
    const minutes = { start: 15, use: 30 };
    expect(computerHandoverOutcome({ action: 'timeout' }, false, minutes).text).toMatch(/within 15 minutes/);
    expect(computerHandoverOutcome({ action: 'timeout' }, true, minutes).text).toMatch(/after 30 minutes/);
    expect(computerHandoverOutcome({ action: 'gone' }, true, minutes).isError).toBe(true);
    expect(computerHandoverOutcome({ action: 'cancel', note: 'a "b"' }, true, minutes).text).toBe(
      'The user stopped before finishing, saying: "a \'b\'". Take a screenshot (computer_screenshot) before going on: the screen has changed.',
    );
  });

  it('leaves the user the control they had as a hand-over ends, and asks for one hand-over at a time', async () => {
    const { service, handovers } = setup();
    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    const card = () => ({ update: () => undefined });
    const asking = ctx({ ask: async () => ({ allow: true }), handoverCard: card });
    service.takeControl('c1');
    const first = service.handOver(asking, 'Sign in');
    // Another agent's (a chat of the same folder too) is refused while this one is asked, from its start on.
    expect(await service.handOver(ctx({ ...asking, agentId: 'a2', agentName: 'Codex' }), 'Me too')).toMatchObject({
      isError: true,
      text: expect.stringContaining('already asked'),
    });
    await vi.waitFor(() => expect(service.view('c1').handover).toBeDefined());
    handovers.answer('c1', service.view('c1').handover!.id, { action: 'cancel' });
    await first;
    expect(service.view('c1').control).toBe('user');
    // Taken over while the user had it already: it stays theirs as the turn ends.
    const turn = new AbortController();
    const second = service.handOver({ ...asking, signal: turn.signal }, 'Again');
    await vi.waitFor(() => expect(service.view('c1').handover).toBeDefined());
    handovers.answer('c1', service.view('c1').handover!.id, { action: 'start', mode: 'computer' });
    await vi.waitFor(() => expect(service.view('c1').handover?.status).toBe('active'));
    turn.abort();
    await expect(second).rejects.toThrow();
    expect(service.view('c1').control).toBe('user');
    expect(service.view('c1').handover).toBeUndefined();
    // One that gave the user control gives it back as the turn ends.
    service.handBack('c1');
    const again = new AbortController();
    const third = service.handOver({ ...asking, signal: again.signal }, 'Once more');
    await vi.waitFor(() => expect(service.view('c1').handover).toBeDefined());
    handovers.answer('c1', service.view('c1').handover!.id, { action: 'start', mode: 'computer' });
    await vi.waitFor(() => expect(service.view('c1').control).toBe('user'));
    again.abort();
    await expect(third).rejects.toThrow();
    expect(service.view('c1').control).toBe('agents');
    await service.shutdown();
  });

  it('starts again only once a suspend under way has ended', async () => {
    let release: (() => void) | undefined;
    const { service, runs, advance } = setup({
      // The first suspend only.
      before: (args) => (args.includes('suspend') && !release ? new Promise<void>((resolve) => (release = resolve)) : undefined),
    });
    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    advance(61_000);
    const idle = service.suspendIdle();
    await vi.waitFor(() => expect(service.view('c1').status).toBe('stopping'));
    const call = service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    await new Promise((resolve) => setTimeout(resolve, 30));
    const suspendAt = runs.findIndex((r) => r.includes('suspend'));
    expect(runs.slice(suspendAt + 1)).toEqual([]);
    release!();
    await idle;
    expect((await call).isError).toBeFalsy();
    expect(runs.slice(suspendAt + 1).some((r) => r.includes('info'))).toBe(true);
    expect(service.view('c1').status).toBe('ready');
    await service.shutdown();
  });

  it('stops a start under way when its computer is deleted, and keeps nothing it started', async () => {
    let release: (() => void) | undefined;
    const { service, runs, mcpStarts } = setup({
      // The first create only.
      before: (args) => (args.includes('create') && !release ? new Promise<void>((resolve) => (release = resolve)) : undefined),
    });
    const call = service.call(ctx(), 'computer_screenshot', {}, 'screenshot').catch((err: Error) => err);
    await vi.waitFor(() => expect(runs.some((r) => r.includes('create'))).toBe(true));
    const removing = service.removeByName(NAME);
    release!();
    await removing;
    expect(await call).toBeInstanceOf(Error);
    expect(runs.at(-1)).toEqual(['sb', 'rm', 'local:' + NAME, '--force']);
    expect(mcpStarts()).toBe(0);
    expect(service.view('c1').status).toBe('off');
    // Used again, it is made again.
    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    expect(service.view('c1').status).toBe('ready');
    await service.shutdown();
  });

  it('says what was done in the language each panel asks in', async () => {
    const { service } = setup();
    const seen = { en: [] as ComputerScreenEvent[], zh: [] as ComputerScreenEvent[] };
    const stop = [
      withLang('en', () => service.watch('c1', (e) => seen.en.push(e))),
      withLang('zh-TW', () => service.watch('c1', (e) => seen.zh.push(e))),
    ];
    service.takeControl('c1');
    const said = (events: ComputerScreenEvent[]) => {
      const state = events.filter((e) => e.type === 'state').at(-1);
      return state?.type === 'state' ? state.view.recent.at(-1)?.what : undefined;
    };
    expect(said(seen.en)).toBe('You took control of the computer');
    expect(said(seen.zh)).toBe('你接手了電腦');
    expect(withLang('en', () => service.view('c1').recent.at(-1)?.what)).toBe('You took control of the computer');
    for (const end of stop) end();
    await service.shutdown();
  });

  it('is suspended when unused, turned off and deleted on the user’s word', async () => {
    const { service, runs, advance } = setup();
    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    await service.suspendIdle();
    expect(runs.some((r) => r.includes('suspend'))).toBe(false);
    advance(61_000);
    await service.suspendIdle();
    expect(runs.at(-1)).toEqual(['sb', 'suspend', 'local:' + NAME]);
    expect(service.view('c1').status).toBe('off');
    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    expect(runs.some((r) => r.includes('resume'))).toBe(false);
    await service.turnOff('c1');
    expect(service.view('c1').status).toBe('off');
    await service.removeByName(NAME);
    expect(runs.at(-1)).toEqual(['sb', 'rm', 'local:' + NAME, '--force']);
    expect(service.view('c1')).toMatchObject({ status: 'off', recent: [] });
    await service.shutdown();
  });

  it('lists only this data folder’s computers, and gives Settings their chats', async () => {
    const { service } = setup();
    expect(await service.list()).toEqual([{ name: NAME, state: 'suspended' }]);
    const view = await service.settingsView(true, () => [
      { id: 'c1', title: 'Fix the app', cwd: root },
      { id: 'c2', title: 'Try it', cwd: root },
      { id: 'c3', title: 'Other', cwd: ELSEWHERE },
    ]);
    expect(view).toEqual({
      cua: { version: CUA_VERSION, own: true, path: '/x/cua' },
      installs: CUA_VERSION,
      // A computer of this server's is listed: its image is here (Cua never clears one a sandbox uses).
      image: { downloadedAt: expect.any(Number) },
      runtime: { ready: true, detail: 'Docker Engine' },
      computers: [{ name: NAME, folder: root, chats: ['Fix the app', 'Try it'], status: 'off' }],
    });
    await service.shutdown();
  });

  it('is shared by the chats of one working directory, another folder getting its own', async () => {
    const { service, runs } = setup();
    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    // Another chat in the same folder: the same computer, already on.
    await service.call(ctx({ convId: 'c2' }), 'computer_screenshot', {}, 'screenshot');
    expect(runs.filter((r) => r.includes('create'))).toHaveLength(1);
    expect(service.nameOf('c2')).toBe(NAME);
    expect(service.view('c2')).toMatchObject({ status: 'ready', folder: root });
    // Who has control is the computer's, in every chat of the folder; agents of two chats are told apart
    // (their member ids repeat): each looks again after the user had it.
    service.takeControl('c2');
    expect(service.view('c1').control).toBe('user');
    service.handBack('c1');
    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    expect(await service.call(ctx({ convId: 'c2' }), 'computer_click', { x: 1, y: 1 }, 'click')).toEqual({
      text: COMPUTER_LOOK_FIRST,
      isError: true,
    });
    // A chat in another folder: a computer of its own.
    await service.call(ctx({ convId: 'elsewhere' }), 'computer_screenshot', {}, 'screenshot');
    expect(runs.filter((r) => r.includes('create')).map((r) => r[5])).toEqual([NAME, computerName(root, folderKey(ELSEWHERE))]);
    expect(service.view('elsewhere')).toMatchObject({ folder: ELSEWHERE, control: 'agents' });
    await service.shutdown();
  });

  it('deletes a computer by its name from Settings, only one of this data folder', async () => {
    const { service, runs } = setup();
    expect(await service.removeByName('relay-000000-000000000000')).toBe(false);
    expect(await service.removeByName('not a name')).toBe(false);
    expect(await service.removeByName(NAME)).toBe(true);
    expect(runs.at(-1)).toEqual(['sb', 'rm', 'local:' + NAME, '--force']);
    await service.shutdown();
  });

  it('removes Cua from Settings: this server’s computers once deleted, the cache, Cua’s runtime when nothing else is left, and its own copy', async () => {
    let sandboxes = [{ name: NAME, state: 'running', status: 'ready' }];
    const runs: string[][] = [];
    let uninstalled = 0;
    let runtimes = 0;
    // `sb rm` only starts a deletion: the sandbox is listed a while longer.
    let deleting = 0;
    const service = new ComputerService({
      run: async (args) => {
        runs.push(args);
        if (args.includes('ls')) {
          if (deleting && --deleting === 0) sandboxes = sandboxes.filter((s) => s.name !== NAME);
          return ok(JSON.stringify(sandboxes));
        }
        if (args.includes('rm')) deleting = 3;
        if (args.includes('info')) return fail('not found');
        return ok('{}');
      },
      removeRuntime: async () => {
        runtimes++;
        return 'removed';
      },
      removalPollMs: 1,
      available: () => true,
      startMcp: async () => new FakeMcp(),
      dataDir: root,
      handovers: new Handovers(),
      folderOf: () => root,
      shotsDir: () => join(root, 'shots-removal'),
      uninstall: async () => {
        uninstalled++;
        return { removed: true };
      },
    });
    service.startRemoval();
    await vi.waitFor(async () => expect((await service.settingsView(false, () => [])).removal?.state).toBe('success'));
    // The cache is pruned only once the computer is gone.
    expect(runs.map((r) => r.slice(0, 3).join(' '))).toEqual([
      '--json sb ls',
      'sb rm local:' + NAME,
      '--json sb ls',
      '--json sb ls',
      '--json sb ls',
      '--json cache prune',
    ]);
    expect(runs.some((r) => r.includes('host'))).toBe(false);
    expect(runtimes).toBe(1);
    expect(uninstalled).toBe(1);
    const { removal } = await service.settingsView(false, () => []);
    expect(removal?.log).toMatch(/relay-/);
    // Another sandbox left in Cua's home (the user's own): Cua's runtime stays.
    sandboxes = [{ name: 'their-own', state: 'running', status: 'ready' }];
    runs.length = 0;
    service.startRemoval();
    await vi.waitFor(async () => expect((await service.settingsView(false, () => [])).removal?.state).toBe('success'));
    expect(runtimes).toBe(1);
    expect(runs.some((r) => r.includes('rm'))).toBe(false);
    await service.shutdown();
  });

  it('says that Cua is not all gone where its runtime stays (Windows) or could not be removed', async () => {
    for (const [runtime, said] of [
      [async () => 'kept-wsl' as const, /wsl --unregister/],
      [async () => 'kept-docker' as const, /Docker still has other Cua sandboxes/],
      [
        async () => {
          throw new Error('Cua’s Linux VM colima-cua could not be deleted: busy');
        },
        /could not be deleted: busy/,
      ],
    ] as const) {
      const service = new ComputerService({
        run: async (args) => (args.includes('ls') ? ok('[]') : ok('{}')),
        available: () => true,
        startMcp: async () => new FakeMcp(),
        dataDir: root,
        handovers: new Handovers(),
        shotsDir: () => join(root, 'shots-removal4'),
        removeRuntime: runtime,
      });
      withLang('en', () => service.startRemoval());
      await vi.waitFor(async () => expect((await service.settingsView(false, () => [])).removal?.state).toBe('failed'));
      expect((await service.settingsView(false, () => [])).removal?.error).toMatch(said);
      await service.shutdown();
    }
  });

  it('says which steps of removing Cua did not finish', async () => {
    const service = new ComputerService({
      run: async (args) => (args.includes('prune') ? fail('cua: cache is locked') : args.includes('ls') ? ok('[]') : ok('{}')),
      available: () => true,
      startMcp: async () => new FakeMcp(),
      dataDir: root,
      handovers: new Handovers(),
      shotsDir: () => join(root, 'shots-removal3'),
    });
    withLang('en', () => service.startRemoval());
    await vi.waitFor(async () => expect((await service.settingsView(false, () => [])).removal?.state).toBe('failed'));
    expect((await service.settingsView(false, () => [])).removal?.error).toMatch(/Clearing the images.*cache is locked/);
    await service.shutdown();
  });

  it('starts no computer while Cua is being removed', async () => {
    let finish!: () => void;
    const slow = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const service = new ComputerService({
      run: async (args) => {
        if (args.includes('prune')) await slow;
        if (args.includes('ls')) return ok('[]');
        return ok('{}');
      },
      available: () => true,
      startMcp: async () => new FakeMcp(),
      dataDir: root,
      handovers: new Handovers(),
      shotsDir: () => join(root, 'shots-removal2'),
    });
    service.startRemoval();
    await expect(service.call(ctx(), 'computer_screenshot', {}, 'screenshot')).rejects.toThrow();
    finish();
    await vi.waitFor(async () => expect((await service.settingsView(false, () => [])).removal?.state).toBe('success'));
    await service.shutdown();
  });

  it('turns its computers off before Cua is updated, asks Cua nothing and starts none until the update ended', async () => {
    const { service, runs, mcp } = setup();
    const chats = () => [{ id: 'c1', title: 'Fix the app', cwd: root }];
    const listed = await service.settingsView(false, chats);
    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    service.takeControl('c1');
    expect(service.view('c1')).toMatchObject({ status: 'ready', control: 'user' });
    const guard = service.installGuard();
    expect(guard.refuse()).toBeUndefined();
    const job = new InstallJob();
    await withLang('en', () => guard.begin(job));
    // Then Cua is asked once which of this folder's computers still run (here none: the fake lists it suspended).
    expect(runs.slice(-2)).toEqual([
      ['sb', 'suspend', 'local:' + NAME],
      ['--json', 'sb', 'ls', '--local', '--no-size'],
    ]);
    expect(mcp.alive).toBe(false);
    // Control goes back to the agents, and the panel says why the computer went off.
    expect(service.view('c1')).toMatchObject({ status: 'off', control: 'agents' });
    expect(job.view().log).toContain(`Turning off the computer of ${root}`);
    await withLang('en', async () => {
      expect(service.unavailable()).toMatch(/Cua is being updated/);
      expect(service.view('c1').recent.at(-1)?.what).toBe('Turned off for the update of Cua');
      await expect(service.call(ctx(), 'computer_screenshot', {}, 'screenshot')).rejects.toThrow(/Cua is being updated/);
      expect(() => service.turnOn('c1')).toThrow(/Cua is being updated/);
      expect(() => service.startImage()).toThrow(/Cua is being updated/);
      expect(() => service.startRemoval()).toThrow(/Cua is being updated/);
      await expect(service.removeByName(NAME)).rejects.toThrow(/Cua is being updated/);
      await expect(service.viewerLink('c1')).rejects.toThrow(/Cua is being updated/);
    });
    // Settings shows the computers it last listed, without asking Cua (its program is being swapped).
    const asked = runs.length;
    const during = await service.settingsView(true, chats);
    expect(runs.length).toBe(asked);
    expect(during).toMatchObject({ updating: true, computers: listed.computers });
    expect(during.runtime).toBeUndefined();
    guard.end(true);
    expect(service.unavailable()).toBeUndefined();
    expect((await service.settingsView(false, chats)).updating).toBeUndefined();
    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    expect(service.view('c1').status).toBe('ready');
    await service.shutdown();
  });

  it('stops a desktop image’s download and a start under way before Cua is updated; no update while Cua is being removed', async () => {
    let finish!: () => void;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const { service, runs, mcp } = setup({ before: (args) => (args.includes('create') ? held : undefined) });
    // A computer being made: its start ends before the update, and the computer is off (suspended) for it.
    void service.call(ctx(), 'computer_screenshot', {}, 'screenshot').catch(() => undefined);
    await vi.waitFor(() => expect(service.view('c1').status).toBe('starting'));
    const guard = service.installGuard();
    const begun = guard.begin(new InstallJob());
    finish();
    await begun;
    expect(service.view('c1').status).toBe('off');
    expect(mcp.alive).toBe(false);
    expect(runs).toContainEqual(['sb', 'suspend', 'local:' + NAME]);
    guard.end(true);
    // Settings' download of the desktop image: cancelled (it runs again once the update succeeded).
    let pulled!: () => void;
    const pulling = new Promise<void>((resolve) => {
      pulled = resolve;
    });
    const image = setup({
      info: ok(JSON.stringify({ ref: 'ghcr.io/trycua/linux:24.04' })),
      before: (args) => (args.includes('pull') ? pulling : undefined),
    });
    image.service.startImage();
    await vi.waitFor(() => expect(image.runs.some((r) => r.includes('pull'))).toBe(true));
    const update = image.service.installGuard();
    const stopping = update.begin(new InstallJob());
    pulled();
    await stopping;
    expect(image.service.imageState()?.job?.state).toBe('cancelled');
    // The update failed: the download it stopped starts again (after a success, `onInstalled()` starts it).
    update.end(false);
    expect(image.service.imageState()?.job?.state).toBe('running');
    await vi.waitFor(() => expect(image.service.imageState()?.job?.state).toBe('success'));
    const pulls = image.runs.filter((r) => r.includes('pull')).length;
    await update.begin(new InstallJob());
    update.end(false);
    expect(image.runs.filter((r) => r.includes('pull')).length).toBe(pulls);
    await image.service.shutdown();
    // Remove Cua under way: the update is refused.
    const removing = setup({ before: (args) => (args.includes('prune') ? new Promise(() => undefined) : undefined) });
    removing.service.startRemoval();
    expect(withLang('en', () => removing.service.installGuard().refuse())).toMatch(/being removed/);
    await removing.service.shutdown();
    await service.shutdown();
  });

  it('suspends before an update a computer of this data folder that Cua lists running and no chat here has on', async () => {
    const left = computerName(root, join(root, 'left-on'));
    const runs: string[][] = [];
    const service = new ComputerService({
      run: async (args) => {
        runs.push(args);
        if (args.includes('ls'))
          return ok(
            JSON.stringify([
              { name: left, state: 'running', status: 'ready' },
              { name: 'relay-other-x', state: 'running', status: 'ready' },
            ]),
          );
        return ok('{}');
      },
      available: () => true,
      startMcp: async () => new FakeMcp(),
      found: () => ({ bin: '/x/cua', version: CUA_VERSION, own: true }),
      dataDir: root,
      handovers: new Handovers(),
      imageRecord: join(root, 'image-left-on.json'),
    });
    const job = new InstallJob();
    const guard = service.installGuard();
    await guard.begin(job);
    // Only this data folder's: another server's computer is not this one's to turn off.
    expect(runs.filter((r) => r[1] === 'suspend')).toEqual([['sb', 'suspend', 'local:' + left]]);
    expect(job.view().log).toContain(left);
    expect((await service.settingsView(false, () => [])).computers).toEqual([{ name: left, chats: [], status: 'off' }]);
    guard.end(true);
    await service.shutdown();
  });

  it('rolls Cua back as it updates it: its computers turned off, none started meanwhile, then the desktop image', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let kept: { version: string } | undefined = { version: '0.31.0' };
    const rollback = vi.fn(async (job: InstallJob) => {
      job.append('swapping\n');
      await held;
      kept = undefined;
      return '0.31.0';
    });
    const { service, runs } = setup({ previous: () => kept, rollback });
    const chats = () => [{ id: 'c1', title: 'Fix the app', cwd: root }];
    const before = await service.settingsView(false, chats);
    expect(before.previous).toBe('0.31.0');
    expect(before.image?.job).toBeUndefined();
    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    await withLang('en', async () => {
      service.startRollback();
      await vi.waitFor(() => expect(rollback).toHaveBeenCalled());
      expect(runs).toContainEqual(['sb', 'suspend', 'local:' + NAME]);
      expect(service.view('c1')).toMatchObject({ status: 'off', control: 'agents' });
      expect(service.view('c1').recent.at(-1)?.what).toBe('Turned off to roll Cua back');
      expect(service.unavailable()).toMatch(/Cua is being rolled back/);
      await expect(service.call(ctx(), 'computer_screenshot', {}, 'screenshot')).rejects.toThrow(/Cua is being rolled back/);
      expect(() => service.turnOn('c1')).toThrow(/Cua is being rolled back/);
      expect(() => service.startImage()).toThrow('Cua is being rolled back: the desktop image is downloaded once it is done.');
      expect(() => service.startRemoval()).toThrow('Cua is being rolled back: it cannot be removed now.');
      expect(service.installGuard().refuse()).toBe('Cua is being rolled back: it cannot be updated now.');
      await expect(service.removeByName(NAME)).rejects.toThrow(/Cua is being rolled back/);
      await expect(service.viewerLink('c1')).rejects.toThrow(/Cua is being rolled back/);
      // Asked again while it runs: the same rollback.
      service.startRollback();
      expect(rollback).toHaveBeenCalledTimes(1);
      const during = await service.settingsView(false, chats);
      expect(during).toMatchObject({ updating: true, rollback: { state: 'running' } });
      expect(during.previous).toBeUndefined();
      expect(service.busy()).toBe(1);
    });
    release();
    await vi.waitFor(async () => expect((await service.settingsView(false, chats)).rollback?.state).toBe('success'));
    const after = await withLang('en', () => service.settingsView(false, chats));
    expect(after.updating).toBeUndefined();
    expect(after.previous).toBeUndefined();
    expect(after.rollback?.log).toContain(`Turning off the computer of ${root}`);
    expect(after.rollback?.log).toContain('swapping');
    expect(after.rollback?.log).toContain('Rolled back to Cua 0.31.0');
    // The desktop image is downloaded for the cua back in place, as after an update.
    expect(after.image?.job).toBeDefined();
    expect(service.unavailable()).toBeUndefined();
    await service.shutdown();
  });

  it('offers a rollback only over Harness Relay’s own copy in use, never over the user’s own or where none starts', async () => {
    const kept = { previous: () => ({ version: '0.31.0' }), rollback: async () => '0.31.0' };
    for (const found of [{ bin: '/home/u/.local/bin/cua', version: '0.31.22', own: false }, undefined]) {
      const { service } = setup({ ...kept, found });
      expect((await service.settingsView(false, () => [])).previous).toBeUndefined();
      await withLang('en', async () => expect(() => service.startRollback()).toThrow('No earlier copy of Cua is kept to roll back to.'));
      await service.shutdown();
    }
    const own = setup(kept);
    expect((await own.service.settingsView(false, () => [])).previous).toBe('0.31.0');
    await own.service.shutdown();
  });

  it('stops a rollback at shutdown and waits for one swapping its copies; one not swapping yet does not start', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let stopped: boolean | undefined;
    let swapping = false;
    const { service } = setup({
      previous: () => ({ version: '0.31.0' }),
      rollback: async (job) => {
        swapping = true;
        await held;
        stopped = job.abort.signal.aborted;
        job.abort.signal.throwIfAborted();
        return '0.31.0';
      },
    });
    service.startRollback();
    await vi.waitFor(() => expect(swapping).toBe(true));
    let down = false;
    const shutdown = service.shutdown().then(() => {
      down = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(down).toBe(false);
    release();
    await shutdown;
    expect(stopped).toBe(true);
    expect((await service.settingsView(false, () => [])).rollback?.state).toBe('cancelled');
    // Stopped before its swap: none.
    swapping = false;
    const early = setup({ previous: () => ({ version: '0.31.0' }), rollback: async () => ((swapping = true), '0.31.0') });
    early.service.startRollback();
    await early.service.shutdown();
    expect(swapping).toBe(false);
    expect((await early.service.settingsView(false, () => [])).rollback?.state).toBe('cancelled');
  });

  it('rolls back only to a copy kept, never while Cua is updated or removed; a rollback that fails says why', async () => {
    const none = setup();
    await withLang('en', async () => expect(() => none.service.startRollback()).toThrow('No earlier copy of Cua is kept to roll back to.'));
    await none.service.shutdown();
    const { service } = setup({
      previous: () => ({ version: '0.31.0' }),
      rollback: async () => {
        throw new InstallError(() => 'EBUSY: the folder is in use');
      },
    });
    const chats = () => [{ id: 'c1', title: 'Fix the app', cwd: root }];
    const guard = service.installGuard();
    await guard.begin(new InstallJob());
    await withLang('en', async () => expect(() => service.startRollback()).toThrow('Cua is being updated: it cannot be rolled back now.'));
    guard.end(true);
    service.startRemoval();
    await withLang('en', async () => expect(() => service.startRollback()).toThrow('Cua is being removed: it cannot be rolled back now.'));
    await vi.waitFor(async () => expect((await service.settingsView(false, chats)).removal?.state).not.toBe('running'));
    service.startRollback();
    await vi.waitFor(async () => expect((await service.settingsView(false, chats)).rollback?.state).toBe('failed'));
    const failed = await service.settingsView(false, chats);
    expect(failed.rollback?.error).toBe('EBUSY: the folder is in use');
    expect(failed.updating).toBeUndefined();
    expect(service.unavailable()).toBeUndefined();
    await service.shutdown();
  });

  it('tells Settings that its own cua is outdated, or too old, and that the user’s own is neither', async () => {
    const old = setup({ found: { bin: '/x/cua', version: '0.0.1', own: true } });
    expect((await old.service.settingsView(false, () => [])).cua).toEqual({ version: '0.0.1', own: true, path: '/x/cua', outdated: true });
    const tooOld = setup({ found: { tooOld: true, bin: '/x/cua', version: '0.20.0', own: true } });
    expect(await tooOld.service.settingsView(false, () => [])).toMatchObject({ tooOld: { path: '/x/cua', version: '0.20.0', own: true } });
    const theirs = setup({ found: { bin: '/home/u/.local/bin/cua', version: '0.0.1', own: false } });
    expect((await theirs.service.settingsView(false, () => [])).cua).toEqual({
      version: '0.0.1',
      own: false,
      path: '/home/u/.local/bin/cua',
    });
    for (const x of [old, tooOld, theirs]) await x.service.shutdown();
  });

  it('gives a link to Cua’s viewer through its proxy, whose powers follow control, closed when the computer stops', async () => {
    const { service, runs } = setup();
    await expect(service.viewerLink('c1')).rejects.toMatchObject({ status: 409 });
    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    const views = () => runs.filter((r) => r.includes('view'));
    const watching = await service.viewerLink('c1');
    // The proxy's page and token, never Cua's ticket (`cua-watch-1`).
    expect(watching).toEqual({ url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/viewer\/#ticket=[\w-]{40,}$/), viewOnly: true });
    expect(watching.url).not.toContain('cua-');
    expect(views()).toEqual([['--json', 'sb', 'view', `local:${NAME}`, '--no-open', '--ttl', '30m', '--files', 'none', '--view-only']]);
    expect(await viewerState(watching.url)).toEqual({ mode: 'watch' });

    // The user takes control: the same proxy, now with input (Cua's ticket with input made for it).
    service.takeControl('c1');
    expect(await viewerState(watching.url)).toEqual({ mode: 'input' });
    const using = await service.viewerLink('c1');
    expect(using).toEqual({ url: watching.url, viewOnly: false });
    expect(views().at(-1)).not.toContain('--view-only');
    service.handBack('c1');
    expect(await viewerState(watching.url)).toEqual({ mode: 'watch' });

    // Turned off: the proxy closes with it, and the next link is another's.
    await service.turnOff('c1');
    await expect(viewerState(watching.url)).rejects.toThrow();
    await expect(service.viewerLink('c1')).rejects.toMatchObject({ status: 409 });
    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    const again = await service.viewerLink('c1');
    expect(again.url).not.toBe(watching.url);
    await service.shutdown();
    await expect(viewerState(again.url)).rejects.toThrow();
    // Shutting down: no link at all.
    await expect(service.viewerLink('c1')).rejects.toMatchObject({ status: 503 });
  });

  it('gives the chats of one folder the same viewer, its ticket made once', async () => {
    const { service, runs } = setup();
    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    const [a, b] = await Promise.all([service.viewerLink('c1'), service.viewerLink('c2')]);
    expect(b.url).toBe(a.url);
    expect(runs.filter((r) => r.includes('view'))).toHaveLength(1);
    await service.shutdown();
  });

  it('keeps the computer awake while a tab of its viewer is in front, as a panel watching it does, never one behind', async () => {
    const { service, advance } = setup();
    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    const { url } = await service.viewerLink('c1');
    // In front (nothing done in the panel): the computer is in use, past its idle time.
    advance(50_000);
    await viewerState(url, 1);
    advance(50_000);
    await service.suspendIdle();
    expect(service.view('c1').status).toBe('ready');
    // Behind other windows: idle, it is suspended, and its viewer closes.
    advance(30_000);
    await viewerState(url, 0);
    advance(31_000);
    await service.suspendIdle();
    expect(service.view('c1').status).toBe('off');
    await expect(viewerState(url)).rejects.toThrow();
    await service.shutdown();
  });

  it('says the computer stopped, not how Cua failed, when it stops while the viewer’s ticket is made', async () => {
    let open!: () => void;
    const held = new Promise<void>((resolve) => (open = resolve));
    const { service, runs } = setup({
      before: (args) => (args.includes('view') ? held.then(() => Promise.reject(new Error('cua went away'))) : undefined),
    });
    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    const asked = service.viewerLink('c1');
    await vi.waitFor(() => expect(runs.some((r) => r.includes('view'))).toBe(true));
    await service.turnOff('c1');
    open();
    await expect(asked).rejects.toMatchObject({ status: 409 });
    await service.shutdown();
  });

  it('closes the viewer with its computer however it stops: its MCP server gone, deleted, Cua removed', async () => {
    let removing = false;
    let open!: () => void;
    const held = new Promise<void>((resolve) => (open = resolve));
    // Remove Cua held at deleting the computers: while it runs.
    const { service, mcpExit } = setup({ before: (args) => (removing && args[1] === 'rm' ? held : undefined) });
    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    const first = (await service.viewerLink('c1')).url;
    mcpExit('cua mcp exited');
    expect(service.view('c1').status).toBe('failed');
    await expect(viewerState(first)).rejects.toThrow();

    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    const second = (await service.viewerLink('c1')).url;
    expect(await service.removeByName(NAME)).toBe(true);
    await expect(viewerState(second)).rejects.toThrow();

    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    const third = (await service.viewerLink('c1')).url;
    removing = true;
    service.startRemoval();
    // Closed as the removal starts, the computer still listed; and no link while it runs.
    await expect(viewerState(third)).rejects.toThrow();
    await expect(service.viewerLink('c1')).rejects.toMatchObject({ status: 409 });
    open();
    await vi.waitFor(async () => expect((await service.settingsView(false, () => [])).removal?.state).not.toBe('running'));
    await service.shutdown();
  });

  it('refuses to start when Cua is not installed', async () => {
    const { service } = setup({ available: false });
    expect(service.unavailable()).toMatch(/Cua/);
    await expect(service.call(ctx(), 'computer_screenshot', {}, 'screenshot')).rejects.toThrow(/Cua/);
    expect(() => service.turnOn('c1')).toThrow(/Cua/);
    expect(await service.settingsView(false, () => [])).toMatchObject({ computers: [] });
    await service.shutdown();
  });
});

describe('the desktop image', () => {
  // cua's log as it writes it (cua 0.31.2 with `CUA_LOG=info,bollard::read=debug`, Docker on Linux).
  const at = '\x1b[2m2026-11-27T18:02:20.454764Z\x1b[0m';
  const debug = (event: object) =>
    `${at} \x1b[34mDEBUG\x1b[0m \x1b[2mbollard::read\x1b[0m\x1b[2m:\x1b[0m Decoding JSON line from stream: ${JSON.stringify(event)}\r`;
  const DIGEST = 'sha256:' + '3c'.repeat(32);
  const info = `${at} \x1b[32m INFO\x1b[0m \x1b[2mcua_vmm::container\x1b[0m\x1b[2m:\x1b[0m pulling image \x1b[3mimage\x1b[0m\x1b[2m=\x1b[0m"ghcr.io/trycua/linux@${DIGEST}"`;
  const layer = (status: string, id: string, progressDetail: object = {}) => debug({ status, progressDetail, id });
  const REF = 'ghcr.io/trycua/linux:24.04';
  const CATALOG = {
    ref: REF,
    sizes: {
      platforms: [
        { arch: 'amd64', download: 1_400_706_377 },
        { arch: 'arm64', download: 1_326_181_369 },
      ],
    },
  };
  const pulled = ok(JSON.stringify({ kind: 'container', reference: `ghcr.io/trycua/linux@${DIGEST}`, size_bytes: 4_952_372_379 }));

  it('finds the desktop image’s reference in Cua’s catalog, with what a pull downloads for this processor', () => {
    expect(desktopImage(CATALOG, 'x64')).toEqual({ ref: REF, download: 1_400_706_377 });
    expect(desktopImage(CATALOG, 'arm64')).toEqual({ ref: REF, download: 1_326_181_369 });
    expect(desktopImage({ ref: REF }, 'x64')).toEqual({ ref: REF });
    expect(desktopImage({ ref: `ghcr.io/trycua/linux@${DIGEST}` }, 'x64')?.ref).toBe(`ghcr.io/trycua/linux@${DIGEST}`);
    // Never an option of cua's, nor anything but a registry's reference.
    for (const ref of ['--runtime=runc/x', '-x/y', 'linux', 'ghcr.io/trycua/linux:24.04 --force', ''])
      expect(desktopImage({ ref }, 'x64')).toBeUndefined();
    expect(desktopImage(undefined)).toBeUndefined();
    expect(desktopImage([CATALOG])).toBeUndefined();
  });

  it('reads Docker’s pull progress from cua’s log: the layers to download, of the catalog’s size until each says its own', () => {
    const p = new PullProgress(1000);
    expect(p.line(info)).toBeUndefined();
    expect(p.line('cua: provider not configured')).toBeUndefined();
    // The image's own line, and its configuration's (a blob that is not a layer), count for nothing.
    expect(p.line(debug({ status: 'Pulling from trycua/linux', id: `ghcr.io/trycua/linux@${DIGEST}` }))).toBeUndefined();
    expect(p.line(layer('Pulling fs layer', '1e6e7ca511b9'))).toEqual({ done: 0, total: 1000 });
    expect(p.line(layer('Waiting', 'db1d5603818e'))).toEqual({ done: 0, total: 1000 });
    expect(p.line(layer('Already exists', '0db1ede1885b'))).toEqual({ done: 0, total: 1000 });
    expect(p.line(layer('Download complete', 'fd18d7b2aa35', { hidecounts: true }))).toEqual({ done: 0, total: 1000 });
    expect(p.line(layer('Downloading', '1e6e7ca511b9', { current: 100, total: 300 }))).toEqual({ done: 100, total: 1000 });
    // Every layer has said its size: theirs, though the catalog said less.
    expect(p.line(layer('Downloading', 'db1d5603818e', { current: 50, total: 900 }))).toEqual({ done: 150, total: 1200 });
    expect(p.line(layer('Download complete', '1e6e7ca511b9', { hidecounts: true }))).toEqual({ done: 350, total: 1200 });
    expect(p.line(layer('Extracting', '1e6e7ca511b9', { current: 1, units: 's' }))).toEqual({ done: 350, total: 1200 });
    expect(p.line(layer('Pull complete', 'db1d5603818e', { hidecounts: true }))).toEqual({ done: 1200, total: 1200 });
    // A layer Docker downloads again (its retry) starts from nothing: the bar does not go back.
    const retry = new PullProgress();
    retry.line(layer('Pulling fs layer', 'aaaaaaaaaaaa'));
    expect(retry.line(layer('Downloading', 'aaaaaaaaaaaa', { current: 80, total: 100 }))).toEqual({ done: 80, total: 100 });
    expect(retry.line(layer('Downloading', 'aaaaaaaaaaaa', { current: 5, total: 100 }))).toEqual({ done: 80, total: 100 });
    expect(retry.line(layer('Downloading', 'aaaaaaaaaaaa', { current: 90, total: 100 }))).toEqual({ done: 90, total: 100 });
    // What is not a line of the stream, or not one it knows.
    expect(p.line(debug({ status: 'Digest: ' + DIGEST }))).toBeUndefined();
    expect(p.line(`${at} DEBUG bollard::read: Decoding JSON line from stream: {not json`)).toBeUndefined();
    expect(
      p.line(`${at} DEBUG other::module: Decoding JSON line from stream: {"status":"Downloading","id":"aaaaaaaaaaaa"}`),
    ).toBeUndefined();
  });

  it('keeps the total while some layers have not said their size: the catalog’s, or the layers’ so far when more, else none', () => {
    // A little larger than the catalog said (seen with cua 0.31.2): the layers' sum, never no total.
    const larger = new PullProgress(100);
    larger.line(layer('Pulling fs layer', 'aaaaaaaaaaaa'));
    larger.line(layer('Pulling fs layer', 'bbbbbbbbbbbb'));
    expect(larger.line(layer('Downloading', 'aaaaaaaaaaaa', { current: 60, total: 110 }))).toEqual({ done: 60, total: 110 });
    expect(larger.line(layer('Downloading', 'bbbbbbbbbbbb', { current: 0, total: 5 }))).toEqual({ done: 60, total: 115 });
    // Without the catalog's size: a total only once every layer has one (a small one that never said is done).
    const none = new PullProgress();
    none.line(layer('Pulling fs layer', 'aaaaaaaaaaaa'));
    none.line(layer('Pulling fs layer', 'bbbbbbbbbbbb'));
    none.line(layer('Pulling fs layer', 'cccccccccccc'));
    expect(none.line(layer('Downloading', 'aaaaaaaaaaaa', { current: 10, total: 100 }))).toEqual({ done: 10 });
    expect(none.line(layer('Download complete', 'cccccccccccc', { hidecounts: true }))).toEqual({ done: 10 });
    expect(none.line(layer('Downloading', 'bbbbbbbbbbbb', { current: 5, total: 50 }))).toEqual({ done: 15, total: 150 });
  });

  it('keeps cua’s own words of its log for the job’s, without its colours, times or debug lines', () => {
    expect(cuaLogLine(info)).toBe(`pulling image image="ghcr.io/trycua/linux@${DIGEST}"`);
    expect(
      cuaLogLine(`${at} \x1b[33m WARN\x1b[0m \x1b[2mcua_vmm::container\x1b[0m\x1b[2m:\x1b[0m gVisor (runsc) not available; using runc`),
    ).toBe('gVisor (runsc) not available; using runc');
    expect(cuaLogLine(layer('Downloading', 'aaaaaaaaaaaa', { current: 1, total: 2 }))).toBeUndefined();
    expect(cuaLogLine('cua: provider not configured: a container engine is not available\r')).toBe(
      'cua: provider not configured: a container engine is not available',
    );
    expect(cuaLogLine('  \r')).toBeUndefined();
  });

  it('reads a record of the stream that holds a carriage return whole: its progress counted, none of it in the job’s log', () => {
    // When a read of Docker's stream (`\r\n` between its lines) ends between a line and its `\r`, cua's
    // Docker client logs a record of that `\r` alone, then the next line's with it in front, again as it
    // comes (seen with cua 0.31.22 on Linux: a hundred lines of the job's log, each a little longer).
    const record = (payload: string) =>
      `${at} \x1b[34mDEBUG\x1b[0m \x1b[2mbollard::read\x1b[0m\x1b[2m:\x1b[0m Decoding JSON line from stream: ${payload}\n`;
    const line = JSON.stringify({
      status: 'Downloading',
      progressDetail: { current: 210_909_897, total: 432_682_682 },
      id: '95cb76b48741',
    });
    const stderr =
      layer('Pulling fs layer', '95cb76b48741') +
      '\n' +
      record('\r') +
      [40, 80, line.length - 3, line.length - 2, line.length - 1].map((n) => record('\r' + line.slice(0, n))).join('') +
      record(`\r${line}\r`) +
      info +
      '\n';
    const progress = new PullProgress(500_000_000);
    const said: string[] = [];
    const seen: Array<{ done: number; total?: number }> = [];
    const split = lfLines((l) => {
      const now = progress.line(l);
      if (now) seen.push(now);
      else if (cuaLogLine(l)) said.push(cuaLogLine(l)!);
    });
    const bytes = Buffer.from(stderr);
    for (let at = 0; at < bytes.length; at += 7) split.push(bytes.subarray(at, at + 7));
    split.end();
    expect(seen.at(-1)).toEqual({ done: 210_909_897, total: 432_682_682 });
    expect(said).toEqual([`pulling image image="ghcr.io/trycua/linux@${DIGEST}"`]);
  });

  it.skipIf(process.platform === 'win32')('runs cua with the log it asks for, its error output read line by line', async () => {
    const dir = join(root, 'runner-' + Math.random().toString(36).slice(2));
    mkdirSync(dir, { recursive: true });
    const bin = join(dir, 'cua');
    writeFileSync(bin, '#!/bin/sh\necho "log: $CUA_LOG" >&2\necho second >&2\necho done\n', { mode: 0o755 });
    const lines: string[] = [];
    const run = cuaRunner(
      () => bin,
      () => ({ PATH: process.env.PATH, CUA_HOME: join(dir, 'home') }),
    );
    const r = await run(['--json', 'image', 'pull', REF], { timeoutMs: 10_000, log: PULL_LOG, onStderrLine: (l) => lines.push(l) });
    expect(r.stdout.trim()).toBe('done');
    expect(lines).toEqual([`log: ${PULL_LOG}`, 'second']);
    // Without asking, cua's own setting: none of the server's.
    const quiet: string[] = [];
    await run(['--version'], { timeoutMs: 10_000, onStderrLine: (l) => quiet.push(l) });
    expect(quiet[0]).toBe('log: ');
  });

  /** A computer service whose cua answers the catalog and pulls as `pull` says; `record`: where the image is recorded. */
  function imageService(
    o: {
      info?: () => SpawnResult;
      pull?: (opts: { signal?: AbortSignal; onStderrLine?: (line: string) => void }) => Promise<SpawnResult>;
      create?: () => Promise<void>;
      /** What `cua cache ls --category docker-images` says (nothing listed by default). */
      cache?: () => SpawnResult;
      version?: string;
      record?: string;
      runtime?: string;
      available?: boolean;
    } = {},
  ) {
    const runs: { args: string[]; log?: string }[] = [];
    const record = o.record ?? join(root, 'image-' + Math.random().toString(36).slice(2), 'cua-image.json');
    const made = new Set<string>();
    const service = new ComputerService({
      run: async (args, opts) => {
        runs.push({ args, ...(opts.log ? { log: opts.log } : {}) });
        if (args[1] === 'images') return o.info?.() ?? ok(JSON.stringify(CATALOG));
        if (args[1] === 'image') return o.pull ? o.pull(opts) : pulled;
        if (args.includes('info'))
          return made.has(args.at(-1)!.replace(/^local:/, ''))
            ? ok(JSON.stringify({ state: 'running', status: 'ready' }))
            : fail('not found: sandbox');
        if (args.includes('create')) {
          await o.create?.();
          made.add(args[args.indexOf('--name') + 1]!);
          return ok('{"status":"ready"}');
        }
        if (args[1] === 'cache') return o.cache?.() ?? ok('[]');
        if (args.includes('ls')) return ok('[]');
        return ok('{}');
      },
      available: () => o.available ?? true,
      found: () => (o.available === false ? undefined : { bin: '/x/cua', version: o.version ?? CUA_VERSION, own: true }),
      runtime: () => o.runtime,
      startMcp: async () => new FakeMcp(),
      dataDir: root,
      imageRecord: record,
      arch: 'x64',
      removalPollMs: 1,
      handovers: new Handovers(),
      folderOf: (id) => (id === 'elsewhere' ? ELSEWHERE : root),
      shotsDir: () => join(dirname(record), 'shots'),
    });
    const pulls = () => runs.filter((r) => r.args[1] === 'image');
    return { service, runs, record, pulls, settings: () => service.settingsView(false, () => []) };
  }

  /** A pull that says how far it is, then waits for `release()`; one that is stopped ends as cua does. */
  function heldPull() {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pull = async (opts: { signal?: AbortSignal; onStderrLine?: (line: string) => void }): Promise<SpawnResult> => {
      for (const line of [
        info,
        layer('Pulling fs layer', '1e6e7ca511b9'),
        layer('Pulling fs layer', 'db1d5603818e'),
        layer('Downloading', '1e6e7ca511b9', { current: 200_000_000, total: 400_000_000 }),
      ])
        opts.onStderrLine?.(line);
      const stopped = new Promise<'stopped'>((resolve) => opts.signal?.addEventListener('abort', () => resolve('stopped'), { once: true }));
      if ((await Promise.race([gate.then(() => 'done' as const), stopped])) === 'stopped')
        return { code: null, stdout: '', stderr: '', timedOut: false, aborted: true } as SpawnResult;
      opts.onStderrLine?.(layer('Downloading', 'db1d5603818e', { current: 1_000_000_000, total: 1_000_000_000 }));
      opts.onStderrLine?.(layer('Pull complete', '1e6e7ca511b9'));
      opts.onStderrLine?.(layer('Pull complete', 'db1d5603818e'));
      return pulled;
    };
    return { pull, release };
  }

  it('downloads it from Settings with Docker’s progress, once at a time, and records it for the cua found', async () => {
    const { pull, release } = heldPull();
    const { service, runs, record, pulls, settings } = imageService({ pull });
    expect((await settings()).image).toEqual({});
    withLang('en', () => service.startImage());
    service.startImage();
    await vi.waitFor(async () => expect((await settings()).image?.job?.progress).toEqual({ done: 200_000_000, total: 1_400_706_377 }));
    expect(pulls()).toHaveLength(1);
    // (Settings' own views list the computers and ask Cua's cache, apart from the download.)
    expect(runs.map((r) => r.args).filter((a) => a[1] !== 'sb' && a[1] !== 'cache')).toEqual([
      ['--json', 'images', 'info', 'linux'],
      ['--json', 'image', 'pull', REF],
    ]);
    // Docker's progress, as cua logs it at debug for its Docker client.
    expect(pulls()[0]!.log).toBe('info,bollard::read=debug');
    expect((await settings()).image?.job?.state).toBe('running');
    expect((await settings()).image?.downloadedAt).toBeUndefined();
    expect(service.busy()).toBe(1);
    release();
    await vi.waitFor(async () => expect((await settings()).image?.job?.state).toBe('success'));
    const { image } = await settings();
    expect(image?.downloadedAt).toEqual(expect.any(Number));
    expect(image?.job?.progress).toEqual({ done: 1_400_000_000, total: 1_400_000_000 });
    // Its log: what ran and cua's own words, never the stream itself.
    expect(image?.job?.log).toContain(`$ cua image pull ${REF}`);
    expect(image?.job?.log).toContain('pulling image image=');
    expect(image?.job?.log).not.toMatch(/Decoding JSON|bollard/);
    expect(service.busy()).toBe(0);
    expect(JSON.parse(readFileSync(record, 'utf8'))).toEqual({ at: image?.downloadedAt, cua: CUA_VERSION });
    await service.shutdown();
    // Another server on this data folder knows it; a cua of another version may make computers of another image.
    const again = imageService({ record });
    expect((await again.settings()).image?.downloadedAt).toBe(image?.downloadedAt);
    await again.service.shutdown();
    const other = imageService({ record, version: '0.32.0' });
    expect((await other.settings()).image).toEqual({});
    await other.service.shutdown();
  });

  it('says on macOS and Windows that the image goes into Cua’s own Linux VM, set up first where it is not', async () => {
    const { service, settings } = imageService({ runtime: 'builtin' });
    withLang('en', () => service.startImage());
    await vi.waitFor(async () => expect((await settings()).image?.job?.state).toBe('success'));
    expect((await settings()).image?.job?.log).toContain("the image goes into Cua's own Linux virtual machine");
    await service.shutdown();
  });

  it('says why it could not be downloaded, in cua’s words, and downloads it again on the user’s word', async () => {
    let catalog = ok(JSON.stringify({ ref: '--runtime=runc/x' }));
    let pullsFail = true;
    const { service, settings } = imageService({
      info: () => catalog,
      pull: async (opts) => {
        if (!pullsFail) return pulled;
        opts.onStderrLine?.(layer('Pulling fs layer', '1e6e7ca511b9'));
        return {
          code: 4,
          stdout: '',
          stderr: `${layer('Pulling fs layer', '1e6e7ca511b9')}\ncua: provider not configured: a container engine is not available: the built-in Linux runtime runs on macOS and Windows\n`,
          timedOut: false,
          aborted: false,
        } as SpawnResult;
      },
    });
    withLang('en', () => service.startImage());
    await vi.waitFor(async () => expect((await settings()).image?.job?.state).toBe('failed'));
    // A catalog that names no reference (here, something that would be an option of cua's) is said so.
    expect((await withLang('en', () => settings())).image?.job?.error).toBe(
      "Could not look up Cua's desktop image: Cua's catalog names no desktop image",
    );
    catalog = fail('cua: images: unknown command');
    service.startImage();
    await vi.waitFor(async () => expect((await settings()).image?.job?.error).toMatch(/unknown command/));
    // Said in the language each request asks in.
    expect((await withLang('en', () => settings())).image?.job?.error).toBe(
      "Could not look up Cua's desktop image: cua: images: unknown command",
    );
    expect((await withLang('zh-TW', () => settings())).image?.job?.error).toMatch(/^無法查到 Cua 的桌面映像檔: cua: images/);
    catalog = ok(JSON.stringify(CATALOG));
    withLang('zh-TW', () => service.startImage());
    await vi.waitFor(async () => expect((await settings()).image?.job?.state).toBe('failed'));
    const { image } = await withLang('en', () => settings());
    expect(image?.job?.error).toBe(
      'Could not download the desktop image: cua: provider not configured: a container engine is not available: the built-in Linux runtime runs on macOS and Windows',
    );
    expect(image?.downloadedAt).toBeUndefined();
    pullsFail = false;
    service.startImage();
    await vi.waitFor(async () => expect((await settings()).image?.downloadedAt).toEqual(expect.any(Number)));
    await service.shutdown();
  });

  it('makes a computer started meanwhile wait for it, its panel told how far it is; the next one is said to start quickly', async () => {
    const { pull, release } = heldPull();
    let createGate: Promise<void> | undefined;
    const { service, runs } = imageService({ pull, create: () => createGate ?? Promise.resolve() });
    service.startImage();
    await vi.waitFor(() => expect(runs.some((r) => r.args[1] === 'image')).toBe(true));
    const states: ComputerScreenEvent[] = [];
    const unwatch = service.watch('c1', (e) => states.push(e));
    withLang('en', () => service.turnOn('c1'));
    await vi.waitFor(() => expect(service.view('c1').image).toEqual({ done: 200_000_000, total: 1_400_706_377 }));
    expect(service.view('c1').status).toBe('starting');
    expect(withLang('en', () => service.view('c1')).recent.map((a) => a.what)).toContain(
      'Waiting for the desktop image Settings is downloading, then making the computer',
    );
    expect(states.some((e) => e.type === 'state' && e.view.image)).toBe(true);
    // Not made beside the download: Cua would download the image a second time.
    expect(runs.some((r) => r.args.includes('create'))).toBe(false);
    release();
    await vi.waitFor(() => expect(service.view('c1').status).toBe('ready'));
    const order = runs.map((r) => (r.args[1] === 'image' ? 'pull' : r.args.includes('create') ? 'create' : '')).filter(Boolean);
    expect(order).toEqual(['pull', 'create']);
    expect(service.view('c1').image).toBeUndefined();
    unwatch();
    // Another folder's computer: the image is here, so its panel does not say a first start downloads it.
    let made!: () => void;
    createGate = new Promise<void>((resolve) => {
      made = resolve;
    });
    service.turnOn('elsewhere');
    await vi.waitFor(() => expect(service.view('elsewhere')).toMatchObject({ status: 'starting', imageReady: true }));
    made();
    await vi.waitFor(() => expect(service.view('elsewhere').status).toBe('ready'));
    expect(service.view('elsewhere').imageReady).toBeUndefined();
    await service.shutdown();
  });

  it('a computer made without Settings’ download records the image too', async () => {
    const { service, settings } = imageService();
    expect((await settings()).image?.downloadedAt).toBeUndefined();
    service.turnOn('c1');
    await vi.waitFor(() => expect(service.view('c1').status).toBe('ready'));
    expect((await settings()).image?.downloadedAt).toEqual(expect.any(Number));
    await service.shutdown();
  });

  it('is stopped by Remove Cua, which forgets it; no download starts while Cua is being removed, nor without Cua', async () => {
    const { pull } = heldPull();
    const { service, record, settings } = imageService({ pull });
    mkdirSync(dirname(record), { recursive: true });
    writeFileSync(record, JSON.stringify({ at: 1, cua: CUA_VERSION }));
    service.startImage();
    await vi.waitFor(async () => expect((await settings()).image?.job?.progress).toBeDefined());
    service.startRemoval();
    await vi.waitFor(async () => expect((await settings()).removal?.state).toBe('success'));
    const { image } = await settings();
    expect(image?.job?.state).toBe('cancelled');
    expect(image?.downloadedAt).toBeUndefined();
    expect(existsSync(record)).toBe(false);
    await service.shutdown();

    // While Cua is being removed (its listing held): no download.
    let listed!: () => void;
    const held = new Promise<void>((resolve) => {
      listed = resolve;
    });
    const removing = new ComputerService({
      run: async (args) => {
        if (args.includes('ls')) await held;
        return args.includes('ls') ? ok('[]') : ok('{}');
      },
      available: () => true,
      startMcp: async () => new FakeMcp(),
      dataDir: root,
      imageRecord: join(root, 'image-removing', 'cua-image.json'),
      handovers: new Handovers(),
      shotsDir: () => join(root, 'shots-image-removing'),
    });
    removing.startRemoval();
    expect(() => withLang('en', () => removing.startImage())).toThrow('Cua is being removed');
    listed();
    await removing.shutdown();

    const missing = imageService({ available: false });
    expect(() => withLang('en', () => missing.service.startImage())).toThrow('Cua is not installed here');
    expect((await missing.settings()).image).toBeUndefined();
    await missing.service.shutdown();
  });

  it('stops a computer waiting for it when Cua is removed: nothing is made, and the record stays gone', async () => {
    const { pull } = heldPull();
    const { service, runs, record, settings } = imageService({ pull });
    service.startImage();
    await vi.waitFor(() => expect(runs.some((r) => r.args[1] === 'image')).toBe(true));
    service.turnOn('c1');
    await vi.waitFor(() => expect(service.view('c1').image).toBeDefined());
    service.startRemoval();
    await vi.waitFor(async () => expect((await settings()).removal?.state).toBe('success'));
    expect(runs.some((r) => r.args.includes('create'))).toBe(false);
    expect(existsSync(record)).toBe(false);
    const { image } = await settings();
    expect(image?.downloadedAt).toBeUndefined();
    expect(image?.job?.state).toBe('cancelled');
    await service.shutdown();
  });

  it('lets a computer waiting for a download that failed make itself, downloading the image as before', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { service, runs, settings } = imageService({
      pull: async () => {
        await gate;
        return fail('cua: provider not configured: a container engine is not available');
      },
    });
    service.startImage();
    await vi.waitFor(() => expect(runs.some((r) => r.args[1] === 'image')).toBe(true));
    service.turnOn('c1');
    // Nothing counted yet: the panel says it is being prepared.
    await vi.waitFor(() => expect(service.view('c1').image).toEqual({ done: 0 }));
    release();
    await vi.waitFor(() => expect(service.view('c1').status).toBe('ready'));
    expect((await settings()).image?.job?.state).toBe('failed');
    expect(runs.some((r) => r.args.includes('create'))).toBe(true);
    await service.shutdown();
  });

  it('stops a computer waiting for it when that computer is deleted, or the server stops: neither is made', async () => {
    const { pull, release } = heldPull();
    const { service, runs, settings } = imageService({ pull });
    service.startImage();
    await vi.waitFor(() => expect(runs.some((r) => r.args[1] === 'image')).toBe(true));
    service.turnOn('c1');
    await vi.waitFor(() => expect(service.view('c1').image).toBeDefined());
    expect(await service.removeByName(NAME)).toBe(true);
    expect(service.view('c1').status).toBe('off');
    // Another folder's, waiting when the server stops.
    service.turnOn('elsewhere');
    await vi.waitFor(() => expect(service.view('elsewhere').image).toBeDefined());
    await service.shutdown();
    release();
    expect(runs.some((r) => r.args.includes('create'))).toBe(false);
    expect((await settings()).image?.job?.state).toBe('cancelled');
  });

  it('waits for a computer being made, which downloads the image itself, then pulls it (quickly)', async () => {
    let made!: () => void;
    const creating = new Promise<void>((resolve) => {
      made = resolve;
    });
    const { service, runs, settings } = imageService({ create: () => creating });
    service.turnOn('c1');
    await vi.waitFor(() => expect(runs.some((r) => r.args.includes('create'))).toBe(true));
    withLang('en', () => service.startImage());
    await vi.waitFor(async () => expect((await settings()).image?.job?.log).toContain('A computer is being made'));
    expect(runs.some((r) => r.args[1] === 'image')).toBe(false);
    made();
    await vi.waitFor(async () => expect((await settings()).image?.job?.state).toBe('success'));
    const order = runs.map((r) => (r.args[1] === 'image' ? 'pull' : r.args.includes('create') ? 'create' : '')).filter(Boolean);
    expect(order).toEqual(['create', 'pull']);
    await service.shutdown();
  });

  it('is cancelled on the user’s word, also while it waits for a computer being made, and starts again', async () => {
    const held = heldPull();
    let pulls = 0;
    const { service, settings } = imageService({ pull: (opts) => (++pulls === 1 ? held.pull(opts) : Promise.resolve(pulled)) });
    service.startImage();
    await vi.waitFor(async () => expect((await settings()).image?.job?.progress).toBeDefined());
    service.cancelImage();
    await vi.waitFor(async () => expect((await settings()).image?.job?.state).toBe('cancelled'));
    expect(service.busy()).toBe(0);
    service.cancelImage();
    service.startImage();
    await vi.waitFor(async () => expect((await settings()).image?.downloadedAt).toEqual(expect.any(Number)));
    await service.shutdown();

    const making = imageService({ create: () => new Promise<void>(() => undefined) });
    making.service.turnOn('c1');
    await vi.waitFor(() => expect(making.runs.some((r) => r.args.includes('create'))).toBe(true));
    making.service.startImage();
    await vi.waitFor(async () => expect((await making.settings()).image?.job?.log).toBeTruthy());
    making.service.cancelImage();
    await vi.waitFor(async () => expect((await making.settings()).image?.job?.state).toBe('cancelled'));
    expect(making.pulls()).toHaveLength(0);
    await making.service.shutdown();
  });

  it('checks the record against Cua’s cache: kept where Cua lists the image, forgotten where the engine lost it, as it was where Cua cannot tell', async () => {
    const entry = (kind: string, orphan: boolean, name = `ghcr.io/trycua/linux@${DIGEST}`) => ({
      name,
      kind,
      orphan,
      category: 'docker-images',
    });
    let listing = ok(JSON.stringify([entry('pulled-image', false)]));
    const { service, record, settings, runs } = imageService({ cache: () => listing });
    // Pulled before (by a first start, another server): recorded now.
    expect((await settings()).image?.downloadedAt).toEqual(expect.any(Number));
    expect(existsSync(record)).toBe(true);
    expect(runs.some((r) => r.args.join(' ') === '--json cache ls --category docker-images')).toBe(true);
    // Cua cannot reach its engine (its VM off), or speaks of another image only: the record stands.
    for (const said of [
      ok('[]'),
      fail('cua: no engine'),
      ok(JSON.stringify([entry('stale-record', true, `ghcr.io/trycua/linux-dev@${DIGEST}`)])),
    ]) {
      listing = said;
      expect((await settings()).image?.downloadedAt).toEqual(expect.any(Number));
    }
    // Removed from Docker, or cleared from Cua's cache: no longer said to be here.
    listing = ok(JSON.stringify([entry('stale-record', true)]));
    expect((await settings()).image).toEqual({});
    expect(existsSync(record)).toBe(false);
    await service.shutdown();
  });

  it('stops a download under way at shutdown, and starts none after', async () => {
    const { pull } = heldPull();
    const { service, settings } = imageService({ pull });
    service.startImage();
    await vi.waitFor(async () => expect((await settings()).image?.job?.progress).toBeDefined());
    await service.shutdown();
    expect((await settings()).image?.job?.state).toBe('cancelled');
    expect(service.busy()).toBe(0);
    expect(() => service.startImage()).toThrow();
  });
});

describe('copying files in and out', () => {
  const work = join(root, 'work');
  const outside = join(root, 'outside');
  mkdirSync(join(work, 'sub'), { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(work, 'app.py'), 'print(1)');
  writeFileSync(join(outside, 'secret.txt'), 'no');
  const linked = process.platform !== 'win32';
  if (linked) symlinkSync(join(outside, 'secret.txt'), join(work, 'link.txt'));

  it('takes only paths inside the working directory, links resolved', () => {
    expect(insideFolder(work, 'app.py')).toBe(join(work, 'app.py'));
    expect(insideFolder(work, '../outside/secret.txt')).toEqual({ error: expect.stringContaining('outside') });
    expect(insideFolder(work, join(outside, 'secret.txt'))).toEqual({ error: expect.stringContaining('outside') });
    expect(insideFolder(work, 'missing.txt')).toEqual({ error: expect.stringContaining('does not exist') });
    expect(insideFolder(work, 'sub/new.txt', true)).toBe(join(work, 'sub', 'new.txt'));
    expect(insideFolder(work, 'sub', true)).toEqual({ error: expect.stringContaining('not a file') });
    expect(insideFolder(work, 'nowhere/new.txt', true)).toEqual({ error: expect.stringContaining('does not exist') });
    expect(insideFolder(work, '')).toEqual({ error: expect.any(String) });
    if (linked) {
      expect(insideFolder(work, 'link.txt')).toEqual({ error: expect.stringContaining('outside') });
      expect(insideFolder(work, 'link.txt', true)).toEqual({ error: expect.stringContaining('not a file') });
    }
    // Windows' own real path (`hiddenNatively()`, against `.git` short names) cannot be asked of a file not
    // made yet: its folder's is. Before, every new file a download would write was refused there.
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      expect(insideFolder(work, 'sub/new.txt', true)).toBe(join(work, 'sub', 'new.txt'));
      expect(insideFolder(work, 'new.txt', true)).toBe(join(work, 'new.txt'));
      expect(insideFolder(work, 'app.py', true)).toBe(join(work, 'app.py'));
      expect(insideFolder(work, '.git/new.txt', true)).toEqual({ error: expect.any(String) });
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
    expect(isGuestPath('/home/cua/x')).toBe(true);
    expect(isGuestPath('home/cua')).toBe(false);
    expect(isGuestPath('/a\nb')).toBe(false);
  });

  const tmp = join(root, 'tmp');
  const data = join(root, 'relay-data');

  it('copies a file in through a copy of its own, and out through a file of its own into place', async () => {
    const uploads: string[] = [];
    const { service, runs } = setup({
      dataDir: data,
      cp: (args) => {
        if (args[3]!.startsWith('local:')) uploads.push(readFileSync(args[2]!, 'utf8'));
      },
    });
    const c = ctx({ cwd: work });
    await service.call(c, 'computer_screenshot', {}, 'screenshot');
    expect(await service.upload(c, 'app.py', '/home/cua/Desktop/app.py', tmp)).toEqual({
      text: 'Copied app.py to /home/cua/Desktop/app.py in the computer.',
    });
    // What cua reads is Harness Relay's copy of the file as it was checked, gone once copied.
    const cp = runs.at(-1)!;
    expect(cp).toEqual(['sb', 'cp', expect.stringContaining(tmp), `local:${computerName(data, folderKey(root))}:/home/cua/Desktop/app.py`]);
    expect(uploads).toEqual(['print(1)']);
    expect(existsSync(cp[2]!)).toBe(false);
    expect((await service.upload(c, 'sub', '/tmp/x', join(root, 'tmp'))).isError).toBe(true);
    expect((await service.upload(c, 'app.py', 'relative', join(root, 'tmp'))).isError).toBe(true);
    expect((await service.download(ctx({ cwd: work, permission: 'read-only' }), '/tmp/r.txt', 'r.txt', join(root, 'tmp'))).isError).toBe(
      true,
    );
    expect(await service.download(c, '/tmp/r.txt', 'sub/r.txt', join(root, 'tmp'))).toEqual({
      text: 'Copied /tmp/r.txt from the computer to sub/r.txt in the working directory.',
    });
    expect(readFileSync(join(work, 'sub', 'r.txt'), 'utf8')).toBe('from the computer');
    await service.shutdown();
  });

  it('never copies what is kept from agents: .git, the data folder, the protected folders, the withheld files', async () => {
    const inner = join(work, 'data');
    mkdirSync(inner, { recursive: true });
    writeFileSync(join(inner, 'relay.db'), 'db');
    mkdirSync(join(work, '.git', 'hooks'), { recursive: true });
    writeFileSync(join(work, '.git', 'config'), '[core]');
    mkdirSync(join(work, 'profile'), { recursive: true });
    writeFileSync(join(work, 'profile', 'Cookies'), 'c');
    // Harness Relay's data folder inside the working directory (a read-only chat may work there).
    const { service, runs } = setup({ dataDir: inner, protectedPaths: [join(work, 'profile')] });
    const c = ctx({ cwd: work });
    await service.call(c, 'computer_screenshot', {}, 'screenshot');
    const before = runs.length;
    for (const path of ['.git/config', 'data/relay.db', 'profile/Cookies'])
      expect(await service.upload(c, path, '/tmp/x', tmp), path).toMatchObject({
        isError: true,
        text: expect.stringMatching(/keeps from agents/),
      });
    for (const path of ['.git/hooks/pre-commit', 'data/new.txt', 'profile/x'])
      expect(await service.download(c, '/tmp/r.txt', path, tmp), path).toMatchObject({
        isError: true,
        text: expect.stringMatching(/keeps from agents/),
      });
    expect(runs.slice(before).some((r) => r[1] === 'cp')).toBe(false);
    expect(existsSync(join(work, '.git', 'hooks', 'pre-commit'))).toBe(false);
    // The files this server withholds (its database's, wherever it is).
    writeFileSync(join(work, 'app.db'), 'x');
    const withheld = new Set([fileKey(statSync(join(work, 'app.db'), { bigint: true }))]);
    expect(insideFolder(work, 'app.db', false, { dataDir: data, protectedPaths: () => [], withheld: () => withheld })).toEqual({
      error: expect.stringMatching(/keeps from agents/),
    });
    await service.shutdown();
  });

  it.skipIf(process.platform === 'win32')(
    'places a file copied out only where it was checked: a link put in its way meanwhile is refused',
    async () => {
      mkdirSync(join(work, 'drop'), { recursive: true });
      const { service } = setup({
        dataDir: data,
        cp: (args) => {
          if (!args[2]!.startsWith('local:')) return;
          rmSync(join(work, 'drop'), { recursive: true });
          symlinkSync(outside, join(work, 'drop'));
        },
      });
      const c = ctx({ cwd: work });
      await service.call(c, 'computer_screenshot', {}, 'screenshot');
      expect(await service.download(c, '/tmp/evil', 'drop/evil.plist', tmp)).toMatchObject({
        isError: true,
        text: expect.stringContaining('outside'),
      });
      expect(existsSync(join(outside, 'evil.plist'))).toBe(false);
      await service.shutdown();
    },
  );

  it.skipIf(process.platform === 'win32')('reads a file it copies in through the descriptor it opened, never through a link', async () => {
    writeFileSync(join(work, 'mine.txt'), 'mine');
    symlinkSync(join(outside, 'secret.txt'), join(work, 'swapped.txt'));
    await expect(pinnedCopy(join(work, 'swapped.txt'), tmp)).rejects.toThrow();
    const copy = await pinnedCopy(join(work, 'mine.txt'), tmp);
    expect(readFileSync(copy, 'utf8')).toBe('mine');
  });
});

describe('the computer tools', () => {
  const { service } = setup();
  const tools = computerTools(service, () => join(root, 'tmp'));
  const byName = new Map(tools.map((t) => [t.name, t]));

  it('look as read, act as act, and hand over at once', () => {
    expect(tools.every((t) => t.group === 'computer')).toBe(true);
    expect(byName.get('computer_screenshot')!.tier).toBe('read');
    expect(byName.get('computer_hand_over')).toMatchObject({ tier: 'read', direct: true });
    for (const name of [
      'computer_click',
      'computer_type',
      'computer_key',
      'computer_scroll',
      'computer_drag',
      'computer_open',
      'computer_shell',
      'computer_upload',
      'computer_download',
    ])
      expect(byName.get(name)!.tier, name).toBe('act');
  });

  it('say what a call does on its approval card', () =>
    withLang('en', () => {
      expect(byName.get('computer_click')!.describe({ x: 10, y: 20 }).title).toBe('Click at (10, 20) on the computer');
      expect(byName.get('computer_click')!.describe({ x: 1, y: 2, double: true }).title).toBe('Double-click at (1, 2) on the computer');
      expect(byName.get('computer_type')!.describe({ text: 'hello' })).toEqual({
        title: 'Type the text below on the computer',
        detail: 'hello',
      });
      expect(byName.get('computer_shell')!.describe({ command: 'apt-get install x' })).toEqual({
        title: 'Run the command below in the computer',
        detail: 'apt-get install x',
      });
      expect(byName.get('computer_upload')!.describe({ path: 'dist/app' }).title).toBe(
        "Copy dist/app from the chat's folder to /home/cua/Desktop/app in the computer",
      );
    }));

  it('check keys and coordinates before anything reaches the computer', async () => {
    expect(keysOf({ keys: 'Ctrl+C' })).toBe('ctrl+c');
    expect(keysOf({ keys: 'page_up' })).toBe('page_up');
    for (const keys of ['', 'ctrl+', '+c', 'a b', 'ctrl+c;rm', 'x'.repeat(40)]) expect(() => keysOf({ keys }), keys).toThrow();
    await expect(byName.get('computer_click')!.run!({ x: -1, y: 0 }, ctx())).rejects.toThrow(/whole number/);
    // Cua's double click has no button: one of another button would be a left one.
    for (const button of ['right', 'middle']) {
      // Before the user is asked (the gateway refuses a call it cannot describe), and when run.
      expect(() => byName.get('computer_click')!.describe({ x: 1, y: 2, double: true, button })).toThrow(/left button only/);
      await expect(byName.get('computer_click')!.run!({ x: 1, y: 2, double: true, button }, ctx())).rejects.toThrow(/left button only/);
    }
    expect(withLang('en', () => byName.get('computer_click')!.describe({ x: 1, y: 2, double: true, button: 'left' }).title)).toBe(
      'Double-click at (1, 2) on the computer',
    );
    expect(await byName.get('computer_type')!.run!({ text: '' }, ctx())).toMatchObject({ isError: true });
    expect(await byName.get('computer_hand_over')!.run!({ reason: ' ' }, ctx())).toMatchObject({ isError: true });
  });
});

describe('the computer tools’ clicks', () => {
  it('click with the button asked for, and double-click with the left one, which Cua’s double click is', async () => {
    const { service, mcp } = setup();
    const click = computerTools(service, () => join(root, 'tmp')).find((t) => t.name === 'computer_click')!;
    await click.run!({ x: 1, y: 2, button: 'right' }, ctx());
    await click.run!({ x: 3, y: 4, double: true }, ctx());
    await click.run!({ x: 5, y: 6, double: true, button: 'left' }, ctx());
    await expect(click.run!({ x: 7, y: 8, double: true, button: 'right' }, ctx())).rejects.toThrow(/left button only/);
    expect(mcp.calls.filter(([name]) => name === 'computer_click' || name === 'computer_double_click')).toEqual([
      ['computer_click', { x: 1, y: 2, button: 'right' }],
      ['computer_double_click', { x: 3, y: 4 }],
      ['computer_double_click', { x: 5, y: 6 }],
    ]);
    await service.shutdown();
  });
});

describe('the panel’s input', () => {
  it('takes only events it knows, in range', () => {
    expect(
      checkComputerInputs([
        { type: 'click', x: 0, y: 1, button: 'right' },
        { type: 'click', x: 0.5, y: 0.5, double: true },
        { type: 'click', x: 0.5, y: 0.5, button: 'left', double: true },
        { type: 'drag', x: 0, y: 0, toX: 1, toY: 1 },
        { type: 'scroll', x: 0.1, y: 0.2, direction: 'up', amount: 2 },
        { type: 'key', keys: 'ctrl+shift+t' },
        { type: 'key', keys: 'page_down' },
        { type: 'text', text: '中文' },
      ]),
    ).toHaveLength(8);
    for (const bad of [
      [],
      'x',
      [{ type: 'click', x: 2, y: 0 }],
      [{ type: 'click', x: 0, y: 0, button: 'back' }],
      // Cua's double click has no button.
      [{ type: 'click', x: 0, y: 0, button: 'right', double: true }],
      [{ type: 'click', x: 0, y: 0, button: 'middle', double: true }],
      [{ type: 'scroll', x: 0, y: 0, direction: 'in', amount: 1 }],
      [{ type: 'scroll', x: 0, y: 0, direction: 'up', amount: 99 }],
      [{ type: 'key', keys: 'ctrl+c; rm -rf' }],
      [{ type: 'text', text: '' }],
      [{ type: 'text', text: 'x'.repeat(2001) }],
      [{ type: 'navigate', url: 'https://x' }],
      Array(51).fill({ type: 'text', text: 'a' }),
    ])
      expect(typeof checkComputerInputs(bad), JSON.stringify(bad).slice(0, 60)).toBe('string');
  });
});

describe('the computer beside Harness Relay (RELAY_COMPUTER)', () => {
  const DIRECT = { ref: 'direct:computer:3211', address: 'computer:3211' };
  const running = () => ok('{"id":"direct:computer:3211","location":"direct","state":"running","status":"ready"}');
  const work = join(root, 'direct-work');
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, 'notes.txt'), 'hello');

  it('is every chat’s and only connected to: never made, woken, suspended or deleted here', async () => {
    const { service, runs, mcpRefs, advance } = setup({ direct: DIRECT, info: running() });
    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    expect(runs).toEqual([['--json', 'sb', 'info', DIRECT.ref]]);
    expect(mcpRefs).toEqual([DIRECT.ref]);
    // A chat in another folder: the same computer, already connected.
    await service.call(ctx({ convId: 'elsewhere' }), 'computer_screenshot', {}, 'screenshot');
    expect(mcpRefs).toHaveLength(1);
    expect(service.view('elsewhere')).toMatchObject({ status: 'ready', direct: DIRECT.address });
    expect(service.view('elsewhere').folder).toBeUndefined();
    service.takeControl('elsewhere');
    expect(service.view('c1').control).toBe('user');
    service.handBack('c1');
    // Unused for a while: Harness Relay's connection ends, the computer runs on.
    advance(61_000);
    await service.suspendIdle();
    expect(service.view('c1').status).toBe('off');
    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    expect(mcpRefs).toEqual([DIRECT.ref, DIRECT.ref]);
    await service.turnOff('c1');
    expect(service.view('c1').status).toBe('off');
    expect(await service.removeByName('direct')).toBe(false);
    await service.shutdown();
    expect(runs.every((r) => r.join(' ') === `--json sb info ${DIRECT.ref}`)).toBe(true);
  });

  it('only disconnects for an update of Cua, and connects again once it is done', async () => {
    const { service, runs, mcpRefs } = setup({ direct: DIRECT, info: running() });
    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    service.takeControl('c1');
    runs.length = 0;
    const guard = service.installGuard();
    const job = new InstallJob();
    await withLang('en', () => guard.begin(job));
    // Nothing suspended or listed: the computer runs on, Compose's.
    expect(runs).toEqual([]);
    expect(service.view('c1')).toMatchObject({ status: 'off', control: 'agents', direct: DIRECT.address });
    expect(job.view().log).toContain('Disconnecting from the computer beside Harness Relay (computer:3211)');
    expect(job.view().log).not.toContain('direct');
    await withLang('en', async () => {
      expect(service.view('c1').recent.at(-1)?.what).toBe('Disconnected for the update of Cua');
      await expect(service.call(ctx(), 'computer_screenshot', {}, 'screenshot')).rejects.toThrow(/Cua is being updated/);
    });
    guard.end(true);
    // No desktop image after it either, and the next use connects again.
    expect(service.imageState()).toBeUndefined();
    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    expect(service.view('c1').status).toBe('ready');
    expect(mcpRefs).toEqual([DIRECT.ref, DIRECT.ref]);
    expect(runs).toEqual([['--json', 'sb', 'info', DIRECT.ref]]);
    await service.shutdown();
  });

  it('says why it cannot connect, and makes no computer instead', async () => {
    const refused = setup({ direct: DIRECT, info: fail('cua: unauthenticated: missing or invalid bearer token (Unauthenticated)') });
    await withLang('en', async () => {
      await expect(refused.service.call(ctx(), 'computer_screenshot', {}, 'screenshot')).rejects.toThrow(/bearer token/);
      expect(refused.service.view('c1')).toMatchObject({ status: 'failed', direct: DIRECT.address });
      expect(refused.service.view('c1').error).toMatch(/computer beside Harness Relay \(computer:3211\) does not answer.*bearer token/);
    });
    expect(refused.runs.some((r) => r.includes('create') || r.includes('resume') || r.includes('restart'))).toBe(false);
    expect(refused.mcpRefs).toEqual([]);
    await refused.service.shutdown();
    // Its token cannot be read: said as such, with no `cua` run at all.
    const runs: string[][] = [];
    const service = new ComputerService({
      run: async (args) => {
        runs.push(args);
        throw new ComputerTokenError('/run/secrets/relay_computer_token: ENOENT');
      },
      available: () => true,
      startMcp: async () => new FakeMcp(),
      found: () => ({ bin: '/x/cua', version: CUA_VERSION, own: true }),
      dataDir: root,
      direct: DIRECT,
      handovers: new Handovers(),
      shotsDir: () => join(root, 'shots-direct-token'),
    });
    await withLang('en', async () => {
      await expect(service.call(ctx(), 'computer_screenshot', {}, 'screenshot')).rejects.toThrow(ComputerTokenError);
      expect(service.view('c1').error).toBe(
        'Could not read the token of the computer beside Harness Relay (RELAY_COMPUTER_TOKEN_FILE): /run/secrets/relay_computer_token: ENOENT',
      );
      expect((await service.settingsView(true, () => [])).runtime).toEqual({ ready: false, detail: service.view('c1').error });
    });
    await service.shutdown();
  });

  it('gives Settings the computer and checks that it answers; no desktop image, no folders’ computers', async () => {
    const { service, runs } = setup({ direct: DIRECT, info: running() });
    const before = await service.settingsView(false, () => [{ id: 'c1', title: 'Fix the app', cwd: root }]);
    expect(before).toEqual({
      cua: { version: CUA_VERSION, own: true, path: '/x/cua' },
      installs: CUA_VERSION,
      direct: { address: DIRECT.address, status: 'off' },
      computers: [],
    });
    expect(runs).toEqual([]);
    expect((await service.settingsView(true, () => [])).runtime).toEqual({ ready: true, detail: DIRECT.address });
    expect(runs).toEqual([['--json', 'sb', 'info', DIRECT.ref]]);
    expect(await service.list()).toEqual([]);
    // Compose pulls its image: Settings downloads none (also not once Cua is installed there).
    service.startImage();
    expect(service.imageState()).toBeUndefined();
    expect(runs).toHaveLength(1);
    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    expect((await service.settingsView(false, () => [])).direct).toEqual({ address: DIRECT.address, status: 'ready' });
    await service.shutdown();
    const down = setup({ direct: DIRECT, info: fail('cua: transport error: dns error: failed to lookup address information') });
    await withLang('en', async () => {
      const { runtime } = await down.service.settingsView(true, () => []);
      expect(runtime).toEqual({
        ready: false,
        detail: expect.stringMatching(/^The computer beside Harness Relay \(computer:3211\) does not answer.*dns error/),
      });
    });
    await down.service.shutdown();
  });

  it('opens no Cua viewer for it, and copies files through its own sandbox', async () => {
    const { service, runs } = setup({ direct: DIRECT, info: running(), dataDir: join(root, 'relay-data-direct') });
    const c = ctx({ cwd: work });
    await service.call(c, 'computer_screenshot', {}, 'screenshot');
    await expect(service.viewerLink('c1')).rejects.toMatchObject({ status: 409 });
    expect(runs.some((r) => r.includes('view'))).toBe(false);
    expect(await service.upload(c, 'notes.txt', '/home/cua/notes.txt', join(root, 'tmp-direct'))).toEqual({
      text: 'Copied notes.txt to /home/cua/notes.txt in the computer.',
    });
    expect(runs.at(-1)).toEqual(['sb', 'cp', expect.any(String), `${DIRECT.ref}:/home/cua/notes.txt`]);
    expect(await service.download(c, '/tmp/r.txt', 'r.txt', join(root, 'tmp-direct'))).toEqual({
      text: 'Copied /tmp/r.txt from the computer to r.txt in the working directory.',
    });
    expect(runs.at(-1)!.slice(0, 3)).toEqual(['sb', 'cp', `${DIRECT.ref}:/tmp/r.txt`]);
    expect(readFileSync(join(work, 'r.txt'), 'utf8')).toBe('from the computer');
    await service.shutdown();
  });

  it('removes only Cua’s program when Cua is removed: nothing of this machine’s computers, cache or runtime', async () => {
    const runs: string[][] = [];
    let runtimes = 0;
    let uninstalled = 0;
    const service = new ComputerService({
      run: async (args) => {
        runs.push(args);
        return args.includes('info') ? running() : ok('[]');
      },
      available: () => true,
      startMcp: async () => new FakeMcp(),
      found: () => ({ bin: '/x/cua', version: CUA_VERSION, own: true }),
      dataDir: root,
      direct: DIRECT,
      handovers: new Handovers(),
      shotsDir: () => join(root, 'shots-direct-removal'),
      removeRuntime: async () => {
        runtimes++;
        return 'removed';
      },
      uninstall: async () => {
        uninstalled++;
        return { removed: true };
      },
    });
    await service.call(ctx(), 'computer_screenshot', {}, 'screenshot');
    runs.length = 0;
    service.startRemoval();
    await vi.waitFor(async () => expect((await service.settingsView(false, () => [])).removal?.state).toBe('success'));
    expect(runs).toEqual([]);
    expect(runtimes).toBe(0);
    expect(uninstalled).toBe(1);
    expect(service.view('c1').status).toBe('off');
    await service.shutdown();
  });
});

describe('container engine detection for Cua on Linux and WSL2', () => {
  it('returns undefined when Cua uses its built-in VM (macOS / native Windows)', async () => {
    expect(await probeComputerEngine({ platform: 'darwin', env: {} })).toBeUndefined();
    expect(await probeComputerEngine({ platform: 'win32', env: {} })).toBeUndefined();
    expect(await probeComputerEngine({ platform: 'linux', env: { CUA_RUNTIME_LINUX: 'builtin' } })).toBeUndefined();
  });

  it('reports desktop-wsl setup options and live phase inside HarnessRelay WSL2', async () => {
    const missing = await probeComputerEngine({
      platform: 'linux',
      env: {},
      desktopWsl: { runtime: 'wsl', phase: 'idle', hasNativeData: false, hasWslData: true, nativeWorktrees: 0 },
      dockerView: async () => ({ state: 'missing', detail: 'Docker missing' }),
      socketAccessible: () => false,
    });
    expect(missing).toEqual({
      state: 'missing',
      environment: 'desktop-wsl',
      distro: 'HarnessRelay',
      canInstall: true,
      command: DESKTOP_WSL_DOCKER_COMMAND,
      detail: 'Docker missing',
    });

    const installing = await probeComputerEngine({
      platform: 'linux',
      env: {},
      desktopWsl: {
        runtime: 'wsl',
        phase: 'idle',
        hasNativeData: false,
        hasWslData: true,
        nativeWorktrees: 0,
        dockerPhase: 'installing',
      },
      dockerView: async () => ({ state: 'missing' }),
      socketAccessible: () => false,
    });
    expect(installing).toMatchObject({ state: 'missing', environment: 'desktop-wsl', phase: 'installing' });

    const readyBySocket = await probeComputerEngine({
      platform: 'linux',
      env: {},
      desktopWsl: { runtime: 'wsl', phase: 'idle', hasNativeData: false, hasWslData: true, nativeWorktrees: 0 },
      dockerView: async () => ({ state: 'missing' }),
      socketAccessible: (p) => p === '/var/run/docker.sock',
    });
    expect(readyBySocket).toEqual({ state: 'ready', environment: 'desktop-wsl', distro: 'HarnessRelay' });
  });

  it('distinguishes standalone WSL2 and native Linux states, and recognizes Podman sockets', async () => {
    const wslStopped = await probeComputerEngine({
      platform: 'linux',
      wsl: true,
      env: { WSL_DISTRO_NAME: 'Ubuntu-24.04' },
      dockerView: async () => ({ state: 'unavailable', detail: 'daemon stopped' }),
      socketAccessible: () => false,
    });
    expect(wslStopped).toEqual({
      state: 'stopped',
      environment: 'wsl',
      distro: 'Ubuntu-24.04',
      command: 'sudo service docker start',
      detail: 'daemon stopped',
    });

    const wslPerm = await probeComputerEngine({
      platform: 'linux',
      wsl: true,
      env: { WSL_DISTRO_NAME: 'Ubuntu-24.04' },
      dockerView: async () => ({ state: 'unavailable', help: 'linux-access', detail: 'permission denied' }),
      socketAccessible: () => false,
    });
    expect(wslPerm).toMatchObject({ state: 'permission', environment: 'wsl', command: 'sudo usermod -aG docker $USER' });

    const linuxStopped = await probeComputerEngine({
      platform: 'linux',
      wsl: false,
      env: {},
      dockerView: async () => ({ state: 'unavailable' }),
      socketAccessible: () => false,
    });
    expect(linuxStopped).toMatchObject({ state: 'stopped', environment: 'linux', command: 'sudo systemctl enable --now docker' });

    const podmanReady = await probeComputerEngine({
      platform: 'linux',
      wsl: false,
      env: { XDG_RUNTIME_DIR: '/run/user/1000' },
      dockerView: async () => ({ state: 'missing' }),
      socketAccessible: (p) => p === '/run/user/1000/podman/podman.sock',
    });
    expect(podmanReady).toEqual({ state: 'ready', environment: 'linux' });

    // Direct DOCKER_HOST and rootless $XDG_RUNTIME_DIR/docker.sock work even without a docker CLI.
    expect(
      await probeComputerEngine({
        platform: 'linux',
        wsl: false,
        env: { DOCKER_HOST: 'unix:///tmp/custom-docker.sock' },
        dockerView: async () => ({ state: 'missing' }),
        socketAccessible: (p) => p === '/tmp/custom-docker.sock',
      }),
    ).toEqual({ state: 'ready', environment: 'linux' });
    expect(
      await probeComputerEngine({
        platform: 'linux',
        wsl: false,
        env: { XDG_RUNTIME_DIR: '/run/user/1000' },
        dockerView: async () => ({ state: 'missing' }),
        socketAccessible: (p) => p === '/run/user/1000/docker.sock',
      }),
    ).toEqual({ state: 'ready', environment: 'linux' });
  });

  it('detects WSL environments via kernel release, env vars, or drvfs mounts, and checks live process group membership', () => {
    expect(isWsl('darwin', '24.0.0', { WSL_DISTRO_NAME: 'Ubuntu' }, ['/mnt/c'])).toBe(false);
    expect(isWsl('win32', '10.0.22631', {}, [])).toBe(false);
    expect(isWsl('linux', '6.6.87.2-microsoft-standard-WSL2', {}, [])).toBe(true);
    expect(isWsl('linux', '6.8.0-generic', { WSL_DISTRO_NAME: 'Ubuntu' }, [])).toBe(true);
    expect(isWsl('linux', '6.8.0-generic', {}, ['/mnt/c'])).toBe(true);
    expect(isWsl('linux', '6.8.0-generic', {}, [])).toBe(false);

    expect(processInGroup('docker', { platform: 'darwin', getgroups: () => [999], readGroupFile: () => 'docker:x:999:relay\n' })).toBe(
      false,
    );
    expect(processInGroup('docker', { platform: 'linux', getgroups: () => [1000, 999], readGroupFile: () => 'docker:x:999:relay\n' })).toBe(
      true,
    );
    expect(processInGroup('docker', { platform: 'linux', getgroups: () => [1000], readGroupFile: () => 'docker:x:999:relay\n' })).toBe(
      false,
    );
  });

  it('turns Cua’s raw missing-container-engine error into a clear localized message, clears stale noEngine once ready, and handles create()', async () => {
    const raw =
      'cua-spaces: provider not configured: a container engine is not available: no Docker-API socket found (DOCKER_HOST, /var/run/docker.sock)';
    expect(NO_CONTAINER_ENGINE.test(raw)).toBe(true);
    let engineReady = false;
    const service = new ComputerService({
      run: async (args, o) => {
        if (args[1] === 'images') return ok(JSON.stringify({ ref: 'ghcr.io/trycua/linux:24.04' }));
        if (args[1] === 'image') {
          o.onStderrLine?.(raw);
          return fail(raw);
        }
        if (args.includes('info')) return fail('not found');
        if (args.includes('create')) return fail(raw);
        return ok('[]');
      },
      available: () => true,
      found: () => ({ bin: '/x/cua', version: CUA_VERSION, own: true }),
      runtime: () => undefined,
      engine: async () =>
        engineReady
          ? { state: 'ready', environment: 'desktop-wsl', distro: 'HarnessRelay' }
          : { state: 'missing', environment: 'desktop-wsl', distro: 'HarnessRelay', canInstall: true },
      startMcp: async () => new FakeMcp(),
      dataDir: root,
      imageRecord: join(root, 'shots-no-engine-img.json'),
      handovers: new Handovers(),
    });
    await withLang('zh-TW', async () => {
      service.startImage();
      await vi.waitFor(async () => expect(service.imageState()?.job?.state).toBe('failed'));
      const view = await service.settingsView(false, () => []);
      expect(view.image?.job?.error).toContain('找不到可用的容器引擎');
      expect(view.image?.job?.log).toContain('no Docker-API socket found');
      expect(view.engine).toEqual({ state: 'missing', environment: 'desktop-wsl', distro: 'HarnessRelay', canInstall: true });

      // Once Docker becomes ready (e.g. Docker Desktop WSL integration enabled without restarting the server),
      // the stale `noEngine` image failure clears automatically.
      engineReady = true;
      const cleared = await service.settingsView(false, () => []);
      expect(cleared.engine).toEqual({ state: 'ready', environment: 'desktop-wsl', distro: 'HarnessRelay' });
      expect(cleared.image?.job).toBeUndefined();

      // Starting a computer when Cua reports no Docker-API socket also surfaces the localized error.
      service.turnOn('c-no-engine');
      await vi.waitFor(() => expect(service.view('c-no-engine').status).toBe('failed'));
      expect(service.view('c-no-engine').error).toContain('找不到可用的容器引擎');
    });
    await service.shutdown();
  });
});
