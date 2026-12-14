/*
 * Tests for Core PR C5 — Linux Attestation & Sealed Launch Core:
 * `src/server/privacy/attest.ts` and `src/server/privacy/sealedLaunch.ts`.
 */
import { describe, expect, it } from 'vitest';
import type { SealedRunPlan } from '../src/server/extensions/contracts';
import {
  attestSealedRuntime,
  checkLinuxPlatform,
  findForbiddenEnvKeys,
  verifyMountInfo,
  verifyNamespaceInodes,
  verifyProcNetDev,
  verifyProcNetRoute,
  verifySealedEnv,
  type AttestationSnapshot,
  type NamespaceInodes,
} from '../src/server/privacy/attest';
import { PrivacyRefusal } from '../src/server/privacy/channels';
import {
  SEALED_SECCOMP_DENIED_SOCKET_DOMAINS,
  SEALED_SECCOMP_DENIED_SYSCALLS,
  buildSealedLaunchSpec,
  verifyPreWriteRecheck,
  type PreWriteSnapshot,
} from '../src/server/privacy/sealedLaunch';

const VALID_NET_DEV = [
  'Inter-|   Receive                                                |  Transmit',
  ' face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed',
  '    lo:       0       0    0    0    0     0          0         0        0       0    0    0    0     0       0          0',
].join('\n');

const VALID_NET_ROUTE_EMPTY = 'Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT\n';

const VALID_NET_ROUTE_LO = [
  'Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT',
  'lo\t0000007F\t00000000\t0001\t0\t0\t0\t000000FF\t0\t0\t0',
].join('\n');

const VALID_MOUNTINFO = [
  '22 1 0:21 / / ro,nosuid,nodev - overlay overlay rw',
  '23 22 0:5 / /proc rw,nosuid,nodev,noexec - proc proc rw',
  '24 22 0:22 / /workspace rw,nosuid,nodev - tmpfs tmpfs rw',
  '25 22 0:23 / /tmp rw,nosuid,nodev - tmpfs tmpfs rw',
].join('\n');

const VALID_INODES: NamespaceInodes = {
  user: 'user:[4026532200]',
  pid: 'pid:[4026532201]',
  net: 'net:[4026532202]',
  mnt: 'mnt:[4026532203]',
};

const VALID_SNAPSHOT: AttestationSnapshot = {
  platform: 'linux',
  kernelRelease: '6.8.0-45-generic',
  procNetDev: VALID_NET_DEV,
  procNetRoute: VALID_NET_ROUTE_EMPTY,
  mountInfo: VALID_MOUNTINFO,
  allowedMountPrefixes: ['/', '/proc', '/workspace', '/tmp'],
  forbiddenMountSubstrings: ['/home/user/.relay-data'],
  env: { PATH: '/usr/bin:/bin', HOME: '/workspace', LANG: 'C.UTF-8' },
  nsBefore: VALID_INODES,
  nsAfter: { ...VALID_INODES },
};

const VALID_PLAN: SealedRunPlan = {
  profile: 'linux-sealed-v1',
  holderPid: 1001,
  inferencePid: 1002,
  workDir: '/workspace',
  mounts: ['/workspace', '/tmp'],
  stdioChannel: 'fd:3',
};

describe('Core PR C5 — Linux Attestation', () => {
  it('enforces Linux >= 5.3 platform gate for pidfd_open', () => {
    expect(checkLinuxPlatform('linux', '5.3.0')).toEqual({ ok: true });
    expect(checkLinuxPlatform('linux', '5.3.0-generic')).toEqual({ ok: true });
    expect(checkLinuxPlatform('linux', '5.15.146.1-microsoft-standard-WSL2')).toEqual({ ok: true });
    expect(checkLinuxPlatform('linux', '6.8.12-arch1-1')).toEqual({ ok: true });

    for (const [platform, release] of [
      ['linux', '4.19.0-25-amd64'],
      ['linux', '5.2.99'],
      ['linux', '5.0.0'],
      ['linux', 'unknown'],
      ['darwin', '23.6.0'],
      ['win32', '10.0.22631'],
    ] as const) {
      const res = checkLinuxPlatform(platform, release);
      expect(res.ok, `${platform}/${release}`).toBe(false);
      if (!res.ok) expect(res.reason).toBe('platform');
    }
  });

  it('verifies /proc/net/dev allows only lo', () => {
    expect(verifyProcNetDev(VALID_NET_DEV)).toBe(true);
    expect(verifyProcNetDev('')).toBe(false);
    expect(verifyProcNetDev('Inter-| Receive | Transmit\n face |bytes|bytes\n')).toBe(false);
    expect(verifyProcNetDev(`${VALID_NET_DEV}\n  eth0: 100 1 0 0 0 0 0 0 100 1 0 0 0 0 0 0\n`)).toBe(false);
    expect(verifyProcNetDev(`${VALID_NET_DEV}\n  wlan0: 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n`)).toBe(false);
    // H-2: interface name containing `|` after the 2-line header must NOT be skipped!
    expect(verifyProcNetDev(`${VALID_NET_DEV}\n  veth|0: 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n`)).toBe(false);
    // Missing standard 2-line header fails closed
    expect(verifyProcNetDev('lo: 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n')).toBe(false);
    expect(verifyProcNetDev('malformed line without colon')).toBe(false);
  });

  it('verifies /proc/net/route has zero non-loopback routes', () => {
    expect(verifyProcNetRoute(VALID_NET_ROUTE_EMPTY)).toBe(true);
    expect(verifyProcNetRoute(VALID_NET_ROUTE_LO)).toBe(true);
    expect(verifyProcNetRoute('')).toBe(false);
    expect(verifyProcNetRoute('garbage header')).toBe(false);
    expect(verifyProcNetRoute(`${VALID_NET_ROUTE_EMPTY}eth0\t00000000\t010011AC\t0003\t0\t0\t0\t00000000\t0\t0\t0\n`)).toBe(false);
  });

  it('verifies /proc/<pid>/mountinfo against allowlist, traversal, and forbidden paths', () => {
    expect(verifyMountInfo(VALID_MOUNTINFO, ['/', '/proc', '/workspace', '/tmp'])).toBe(true);
    expect(verifyMountInfo(VALID_MOUNTINFO, ['/', '/proc', '/workspace', '/tmp'], ['/var/lib/relay'])).toBe(true);

    // Empty or malformed mountinfo fails closed
    expect(verifyMountInfo('', ['/'])).toBe(false);
    expect(verifyMountInfo(VALID_MOUNTINFO, [])).toBe(false);
    expect(verifyMountInfo('bad mountinfo line', ['/'])).toBe(false);

    // `/` prefix must NOT silently allow arbitrary subdirectories like `/etc`
    const withEtc = `${VALID_MOUNTINFO}\n26 22 0:24 / /etc rw - ext4 /dev/sda1 rw\n`;
    expect(verifyMountInfo(withEtc, ['/', '/proc', '/workspace', '/tmp'])).toBe(false);

    // Forbidden built-in paths: /run, docker.sock, XDG_RUNTIME_DIR
    const withRun = `${VALID_MOUNTINFO}\n26 22 0:24 / /run/user/1000 rw - tmpfs tmpfs rw\n`;
    expect(verifyMountInfo(withRun, ['/', '/proc', '/workspace', '/tmp', '/run'])).toBe(false);

    const withDockerSock = `${VALID_MOUNTINFO}\n26 22 0:24 / /workspace/docker.sock rw - tmpfs tmpfs rw\n`;
    expect(verifyMountInfo(withDockerSock, ['/', '/proc', '/workspace', '/tmp'])).toBe(false);

    const withXdg = `${VALID_MOUNTINFO}\n26 22 0:24 / /tmp/XDG_RUNTIME_DIR/bus rw - tmpfs tmpfs rw\n`;
    expect(verifyMountInfo(withXdg, ['/', '/proc', '/workspace', '/tmp'])).toBe(false);

    // Octal-escaped `/run` (`/\162un`) must still be caught!
    const withEscapedRun = `${VALID_MOUNTINFO}\n26 22 0:24 / /\\162un rw - tmpfs tmpfs rw\n`;
    expect(verifyMountInfo(withEscapedRun, ['/', '/proc', '/workspace', '/tmp'])).toBe(false);

    // Traversal `..` must be rejected
    const withTraversal = `${VALID_MOUNTINFO}\n26 22 0:24 / /workspace/../etc rw - tmpfs tmpfs rw\n`;
    expect(verifyMountInfo(withTraversal, ['/', '/proc', '/workspace', '/tmp'])).toBe(false);

    // Caller-supplied forbidden substring (host DATA_DIR)
    const withHostData = `${VALID_MOUNTINFO}\n26 22 0:24 / /workspace/host-data rw - ext4 /dev/sda1 rw\n`;
    expect(verifyMountInfo(withHostData, ['/', '/proc', '/workspace', '/tmp'], ['/workspace/host-data'])).toBe(false);

    // H-3: bind-mount fs root (`fields[3]`) leaking forbidden host path or /run or /var/run/docker.sock
    const bindLeakData = `${VALID_MOUNTINFO}\n26 22 0:24 /home/user/.relay-data /workspace/mnt rw - ext4 /dev/sda1 rw\n`;
    expect(verifyMountInfo(bindLeakData, ['/', '/proc', '/workspace', '/tmp'], ['/home/user/.relay-data'])).toBe(false);

    const bindLeakDocker = `${VALID_MOUNTINFO}\n26 22 0:24 /var/run/docker.sock /workspace/sock rw - tmpfs tmpfs rw\n`;
    expect(verifyMountInfo(bindLeakDocker, ['/', '/proc', '/workspace', '/tmp'])).toBe(false);

    const sourceLeakRun = `${VALID_MOUNTINFO}\n26 22 0:24 / /workspace/sock rw - tmpfs /run/user/1000/bus rw\n`;
    expect(verifyMountInfo(sourceLeakRun, ['/', '/proc', '/workspace', '/tmp'])).toBe(false);

    // H-3: network & host-sharing filesystem types must be rejected
    for (const fsType of ['virtiofs', '9p', 'nfs', 'nfs4', 'cifs', 'smb3', 'fuse.sshfs', 'vboxsf', 'vmhgfs']) {
      const withSharedFs = `${VALID_MOUNTINFO}\n26 22 0:24 / /workspace/share rw - ${fsType} hostshare rw\n`;
      expect(verifyMountInfo(withSharedFs, ['/', '/proc', '/workspace', '/tmp']), fsType).toBe(false);
    }

    // H-3: resolved xdgRuntimeDir option rejects mounts exposing that directory in mountPoint, fsRoot, or source
    const withResolvedXdg = `${VALID_MOUNTINFO}\n26 22 0:24 /tmp/xdg-1000 /workspace/rt rw - tmpfs tmpfs rw\n`;
    expect(verifyMountInfo(withResolvedXdg, ['/', '/proc', '/workspace', '/tmp'], [], { xdgRuntimeDir: '/tmp/xdg-1000' })).toBe(false);
    expect(attestSealedRuntime({ ...VALID_SNAPSHOT, mountInfo: withResolvedXdg, xdgRuntimeDir: '/tmp/xdg-1000' }).ok).toBe(false);
  });

  it('rejects LD_*, *_PROXY, interpreter options, and cloud model API keys in sealed env', () => {
    expect(verifySealedEnv({ PATH: '/usr/bin', HOME: '/workspace', TERM: 'xterm', IGNORED: undefined })).toBe(true);

    for (const key of [
      'LD_PRELOAD',
      'LD_LIBRARY_PATH',
      'ld_audit',
      'HTTP_PROXY',
      'https_proxy',
      'ALL_PROXY',
      'NO_PROXY',
      'NODE_OPTIONS',
      'PYTHONPATH',
      'PYTHONSTARTUP',
      'PERL5OPT',
      'RUBYOPT',
      'OPENAI_API_KEY',
      'ANTHROPIC_API_KEY',
      'GEMINI_API_KEY',
      'XAI_API_KEY',
      'CURSOR_API_KEY',
    ]) {
      expect(verifySealedEnv({ PATH: '/usr/bin', [key]: 'val' }), key).toBe(false);
      expect(findForbiddenEnvKeys({ PATH: '/usr/bin', [key]: 'val' })).toEqual([key]);
    }
  });

  it('verifies namespace inodes exist and match across user, pid, net, mnt', () => {
    expect(verifyNamespaceInodes(VALID_INODES, { ...VALID_INODES })).toBe(true);
    expect(verifyNamespaceInodes(null, VALID_INODES)).toBe(false);
    expect(verifyNamespaceInodes(VALID_INODES, null)).toBe(false);
    expect(verifyNamespaceInodes(VALID_INODES, { ...VALID_INODES, user: 'user:[999]' })).toBe(false);
    expect(verifyNamespaceInodes(VALID_INODES, { ...VALID_INODES, pid: 'pid:[999]' })).toBe(false);
    expect(verifyNamespaceInodes(VALID_INODES, { ...VALID_INODES, net: 'net:[999]' })).toBe(false);
    expect(verifyNamespaceInodes(VALID_INODES, { ...VALID_INODES, mnt: 'mnt:[999]' })).toBe(false);
    expect(verifyNamespaceInodes({ ...VALID_INODES, net: '' }, { ...VALID_INODES, net: '' })).toBe(false);
  });

  it('runs full attestSealedRuntime with platform check first and attestation checks next', () => {
    expect(attestSealedRuntime(VALID_SNAPSHOT)).toEqual({ ok: true });

    // Platform failure takes precedence with reason 'platform'
    const platFail = attestSealedRuntime({
      ...VALID_SNAPSHOT,
      platform: 'darwin',
      procNetDev: null,
    });
    expect(platFail.ok).toBe(false);
    if (!platFail.ok) expect(platFail.reason).toBe('platform');

    // Old Linux kernel fails with reason 'platform'
    const oldKernel = attestSealedRuntime({ ...VALID_SNAPSHOT, kernelRelease: '5.2.0' });
    expect(oldKernel.ok).toBe(false);
    if (!oldKernel.ok) expect(oldKernel.reason).toBe('platform');

    // Unreadable /proc fails with reason 'attestation'
    for (const override of [
      { procNetDev: null },
      { procNetRoute: null },
      { mountInfo: null },
      { nsBefore: null },
      { nsAfter: null },
      { env: { OPENAI_API_KEY: 'sk-test' } },
      { nsAfter: { ...VALID_INODES, net: 'net:[999999]' } },
    ] as Partial<AttestationSnapshot>[]) {
      const res = attestSealedRuntime({ ...VALID_SNAPSHOT, ...override });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.reason).toBe('attestation');
    }
  });
});

describe('Core PR C5 — Sealed Launch Spec & Pre-Write Recheck', () => {
  it('builds an immutable SealedLaunchSpec only after attestation succeeds', () => {
    const spec = buildSealedLaunchSpec(
      VALID_PLAN,
      { ok: true },
      {
        allowedEnvKeys: ['PATH', 'HOME', 'LANG'],
        rawEnv: {
          PATH: '/usr/bin',
          HOME: '/workspace',
          LANG: 'C.UTF-8',
          OPENAI_API_KEY: 'sk-should-be-stripped',
          LD_PRELOAD: '/tmp/evil.so',
          EXTRA_VAR: 'ignored',
        },
      },
    );

    expect(spec.profile).toBe('linux-sealed-v1');
    expect(spec.holderPid).toBe(1001);
    expect(spec.inferencePid).toBe(1002);
    expect(spec.workDir).toBe('/workspace');
    expect(spec.noNewPrivs).toBe(true);
    expect(spec.capabilities).toEqual([]);
    expect(spec.closeRangeFromFd).toBe(3);
    expect(spec.seccompDeniedSyscalls).toEqual([...SEALED_SECCOMP_DENIED_SYSCALLS]);
    expect(spec.seccompDeniedSocketDomains).toEqual([...SEALED_SECCOMP_DENIED_SOCKET_DOMAINS]);
    expect(spec.mounts).toEqual(['/workspace', '/tmp']);
    expect(spec.env).toEqual({ PATH: '/usr/bin', HOME: '/workspace', LANG: 'C.UTF-8' });
    expect(Object.isFrozen(spec)).toBe(true);
    expect(Object.isFrozen(spec.env)).toBe(true);
    expect(Object.isFrozen(spec.mounts)).toBe(true);
    expect(Object.isFrozen(spec.seccompDeniedSyscalls)).toBe(true);
  });

  it('refuses launch when attestation failed, plan reports network address, or allowlist contains forbidden env', () => {
    expect(() =>
      buildSealedLaunchSpec(
        VALID_PLAN,
        { ok: false, reason: 'attestation', detail: 'bad net' },
        {
          allowedEnvKeys: ['PATH'],
          rawEnv: { PATH: '/usr/bin' },
        },
      ),
    ).toThrow(PrivacyRefusal);

    // Plan attempting to inject a provider-reported endpoint or URL (SPLIT §5.5)
    const planWithEndpoint = { ...VALID_PLAN, endpoint: 'http://127.0.0.1:11434' } as unknown as SealedRunPlan;
    expect(() => buildSealedLaunchSpec(planWithEndpoint, { ok: true }, { allowedEnvKeys: ['PATH'], rawEnv: { PATH: '/usr/bin' } })).toThrow(
      PrivacyRefusal,
    );

    const planWithUrlChannel: SealedRunPlan = { ...VALID_PLAN, stdioChannel: 'http://10.0.0.5:8080' };
    expect(() =>
      buildSealedLaunchSpec(planWithUrlChannel, { ok: true }, { allowedEnvKeys: ['PATH'], rawEnv: { PATH: '/usr/bin' } }),
    ).toThrow(PrivacyRefusal);

    // M-2: strict stdioChannel allowlist rejects localhost:port, [::1]:port, and unix sockets; accepts stdio / fd:N / sealed-stdio:*
    for (const badStdio of ['localhost:11434', '[::1]:8080', 'unix:/tmp/sock', 'fd:abc', 'sealed-stdio:bad/path', '']) {
      expect(
        () =>
          buildSealedLaunchSpec(
            { ...VALID_PLAN, stdioChannel: badStdio },
            { ok: true },
            { allowedEnvKeys: ['PATH'], rawEnv: { PATH: '/usr/bin' } },
          ),
        badStdio,
      ).toThrow(PrivacyRefusal);
    }
    for (const goodStdio of ['stdio', 'fd:3', 'sealed-stdio:worker_1.sock']) {
      expect(
        () =>
          buildSealedLaunchSpec(
            { ...VALID_PLAN, stdioChannel: goodStdio },
            { ok: true },
            { allowedEnvKeys: ['PATH'], rawEnv: { PATH: '/usr/bin' } },
          ),
        goodStdio,
      ).not.toThrow();
    }

    // M-2: workDir must be covered by plan.mounts (exact or subpath)
    expect(() =>
      buildSealedLaunchSpec(
        { ...VALID_PLAN, workDir: '/etc/shadow', mounts: ['/workspace', '/tmp'] },
        { ok: true },
        { allowedEnvKeys: ['PATH'], rawEnv: { PATH: '/usr/bin' } },
      ),
    ).toThrow(PrivacyRefusal);
    expect(() =>
      buildSealedLaunchSpec(
        { ...VALID_PLAN, workDir: '/workspace/sub/project', mounts: ['/workspace'] },
        { ok: true },
        { allowedEnvKeys: ['PATH'], rawEnv: { PATH: '/usr/bin' } },
      ),
    ).not.toThrow();

    // Caller accidentally allowlisting a forbidden variable still fails closed
    expect(() =>
      buildSealedLaunchSpec(
        VALID_PLAN,
        { ok: true },
        {
          allowedEnvKeys: ['PATH', 'LD_PRELOAD'],
          rawEnv: { PATH: '/usr/bin', LD_PRELOAD: '/tmp/x.so' },
        },
      ),
    ).toThrow(PrivacyRefusal);

    expect(() =>
      buildSealedLaunchSpec(
        VALID_PLAN,
        { ok: true },
        {
          allowedEnvKeys: ['PATH', 'OPENAI_API_KEY'],
          rawEnv: { PATH: '/usr/bin', OPENAI_API_KEY: 'sk-123' },
        },
      ),
    ).toThrow(PrivacyRefusal);
  });

  it('re-verifies network, mounts, namespaces, and open FDs before writing turn content', () => {
    const baseline: PreWriteSnapshot = {
      procNetDev: VALID_NET_DEV,
      procNetRoute: VALID_NET_ROUTE_EMPTY,
      mountInfo: VALID_MOUNTINFO,
      allowedMountPrefixes: ['/', '/proc', '/workspace', '/tmp'],
      forbiddenMountSubstrings: ['/host-data'],
      nsInodes: VALID_INODES,
      openFds: [0, 1, 2],
    };

    expect(verifyPreWriteRecheck(baseline, { ...baseline })).toEqual({ ok: true });

    // Network drift
    const netDrift = verifyPreWriteRecheck(baseline, {
      ...baseline,
      procNetDev: `${VALID_NET_DEV}\n  eth0: 1 0 0 0 0 0 0 0 1 0 0 0 0 0 0 0\n`,
    });
    expect(netDrift.ok).toBe(false);
    if (!netDrift.ok) expect(netDrift.reason).toBe('network');

    // Mount drift
    const mountDrift = verifyPreWriteRecheck(baseline, {
      ...baseline,
      mountInfo: `${VALID_MOUNTINFO}\n26 22 0:24 / /run/secrets rw - tmpfs tmpfs rw\n`,
    });
    expect(mountDrift.ok).toBe(false);
    if (!mountDrift.ok) expect(mountDrift.reason).toBe('mounts');

    // Namespace inode drift
    const nsDrift = verifyPreWriteRecheck(baseline, {
      ...baseline,
      nsInodes: { ...VALID_INODES, mnt: 'mnt:[999999]' },
    });
    expect(nsDrift.ok).toBe(false);
    if (!nsDrift.ok) expect(nsDrift.reason).toBe('namespaces');

    // Open FD drift (extra leaked FD or unreadable)
    const fdLeak = verifyPreWriteRecheck(baseline, { ...baseline, openFds: [0, 1, 2, 7] });
    expect(fdLeak.ok).toBe(false);
    if (!fdLeak.ok) expect(fdLeak.reason).toBe('fds');

    const fdNull = verifyPreWriteRecheck(baseline, { ...baseline, openFds: null });
    expect(fdNull.ok).toBe(false);
    if (!fdNull.ok) expect(fdNull.reason).toBe('fds');
  });
});
