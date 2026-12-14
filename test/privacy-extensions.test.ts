/*
 * Open-core extension contract, registry, offline Ed25519 entitlement verification, and capability
 * resolution tests (SPLIT §5.3, §6.1, §6.2, §8.2; LIC §3.2, §4.3–4.6).
 */
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readConfig } from '../src/server/config';
import {
  EXTENSION_API_VERSION,
  LOCAL_FIRST_CAPABILITIES,
  isExtensionApiCompatible,
  tierSatisfies,
  type CommercialModuleManifest,
} from '../src/shared/extensions';
import {
  CommercialModuleRegistry,
  CommunityEntitlementService,
  OfflineEntitlementService,
  formatLicenseEnvelope,
  parseLicenseEnvelope,
  type LicensePayload,
  type RuntimeProvider,
} from '../src/server/extensions/contracts';
import { registerCommercialModules } from '../src/server/extensions/server';
import { CapabilitiesService, defaultPlatformGate, isCapabilityReady, resolveCapability } from '../src/server/privacy/capabilities';
import { webExtensions } from '../src/web/extensions';

function makeManifest(overrides: Partial<CommercialModuleManifest> = {}): CommercialModuleManifest {
  return {
    module_id: 'local-first-pro',
    line: 'local-first',
    min_tier: 'personal',
    capabilities: ['local-first.sealed-runtime', 'local-first.cloud-bridge'],
    platforms: ['linux'],
    extension_api: '^1.0.0',
    ...overrides,
  };
}

function makeSignedToken(privateKey: KeyObject, payloadOverrides: Partial<LicensePayload> = {}, kid = 'k-2026'): string {
  const payload: LicensePayload = {
    schema_version: 1,
    issuer: 'harness-relay-licensing',
    audience: 'harness-relay',
    kid,
    license_id: 'lic_001',
    activation_id: 'act_001',
    revision: 1,
    installation_key_hash: createHash('sha256').update('install-pub-key').digest('hex'),
    issued_at: '2026-01-01T00:00:00Z',
    grants: [
      {
        line: 'local-first',
        tier: 'personal',
        term: 'perpetual',
        updates_until: '2027-01-01T00:00:00Z',
      },
    ],
    ...payloadOverrides,
  };
  const bytes = Buffer.from(JSON.stringify(payload), 'utf8');
  const sig = sign(null, bytes, privateKey);
  return formatLicenseEnvelope(kid, bytes, sig);
}

describe('extension API semver compatibility', () => {
  it('checks exact, caret, tilde, comparator ranges, and pinned-major wildcards strictly', () => {
    expect(EXTENSION_API_VERSION).toBe('1.0.0');
    expect(isExtensionApiCompatible('1.0.0', '1.0.0')).toBe(true);
    expect(isExtensionApiCompatible('1.0.1', '1.0.0')).toBe(false);
    expect(isExtensionApiCompatible('^1.0.0', '1.0.0')).toBe(true);
    expect(isExtensionApiCompatible('^1.0.0', '1.5.2')).toBe(true);
    expect(isExtensionApiCompatible('^1.0.0', '2.0.0')).toBe(false);
    expect(isExtensionApiCompatible('^1.2.0', '1.1.9')).toBe(false);
    expect(isExtensionApiCompatible('^0.2.0', '0.2.5')).toBe(true);
    expect(isExtensionApiCompatible('^0.2.0', '0.3.0')).toBe(false);
    expect(isExtensionApiCompatible('^0.0.3', '0.0.3')).toBe(true);
    expect(isExtensionApiCompatible('^0.0.3', '0.0.4')).toBe(false);
    expect(isExtensionApiCompatible('~1.0.0', '1.0.9')).toBe(true);
    expect(isExtensionApiCompatible('~1.0.0', '1.1.0')).toBe(false);
    expect(isExtensionApiCompatible('>=1.0.0 <2.0.0', '1.4.0')).toBe(true);
    expect(isExtensionApiCompatible('>=1.0.0 <2.0.0', '2.0.0')).toBe(false);
    expect(isExtensionApiCompatible('>1.0.0 <=1.2.0', '1.0.0')).toBe(false);
    expect(isExtensionApiCompatible('>1.0.0 <=1.2.0', '1.2.0')).toBe(true);
    expect(isExtensionApiCompatible('1.x', '1.9.0')).toBe(true);
    expect(isExtensionApiCompatible('1.x', '2.0.0')).toBe(false);
    expect(isExtensionApiCompatible('1.0.x', '1.0.4')).toBe(true);
    expect(isExtensionApiCompatible('1.0.x', '1.1.0')).toBe(false);
  });

  it('fails closed on empty, malformed, unpinned wildcard, or leading-zero versions', () => {
    for (const bad of ['', '   ', '*', 'x', '^', '>=1.0', '1.0.0-alpha.1', '01.0.0', '1.0.0 || 2.0.0', 'not-a-version']) {
      expect(isExtensionApiCompatible(bad, '1.0.0'), bad).toBe(false);
    }
    expect(isExtensionApiCompatible('^1.0.0', 'bad')).toBe(false);
  });
});

describe('tier satisfaction rules (LIC §3.2)', () => {
  it('enforces personal/team/trial hierarchy and fails closed on unknown tiers', () => {
    expect(tierSatisfies('personal', 'personal')).toBe(true);
    expect(tierSatisfies('personal', 'team')).toBe(false);
    expect(tierSatisfies('team', 'personal')).toBe(true);
    expect(tierSatisfies('team', 'team')).toBe(true);
    expect(tierSatisfies('trial', 'personal')).toBe(true);
    expect(tierSatisfies('trial', 'trial')).toBe(true);
    expect(tierSatisfies('trial', 'team')).toBe(false);
    expect(tierSatisfies('enterprise', 'personal')).toBe(false);
    expect(tierSatisfies('team', 'unknown')).toBe(false);
  });
});

describe('CommercialModuleRegistry', () => {
  it('is append-only, rejects duplicate module_id / capability / provider, and throws after freeze()', () => {
    const reg = new CommercialModuleRegistry();
    reg.module(makeManifest());
    expect(reg.modules()).toHaveLength(1);
    expect(reg.manifestFor('local-first.sealed-runtime')?.module_id).toBe('local-first-pro');

    // Duplicate module_id
    expect(() => reg.module(makeManifest({ capabilities: ['local-first.export'] }))).toThrow(/Duplicate commercial module_id/);
    // Duplicate capability across different module_id
    expect(() => reg.module(makeManifest({ module_id: 'other', capabilities: ['local-first.sealed-runtime'] }))).toThrow(
      /Duplicate capability/,
    );
    // Rejects network field smuggling (SPLIT §6.2)
    expect(() =>
      reg.module({
        ...makeManifest({ module_id: 'net', capabilities: ['local-first.export'] }),
        network: ['example.com'],
      } as CommercialModuleManifest),
    ).toThrow(/network/);

    const fakeRuntime: RuntimeProvider = {
      prepareRun: async (req) => ({ profile: 'linux-netns', holderPid: 100, inferencePid: 101, workDir: req.workDir, mounts: [] }),
      healthCheck: async () => ({ ok: true }),
    };
    reg.localFirst({ runtime: fakeRuntime });
    expect(() => reg.localFirst({ runtime: fakeRuntime })).toThrow(/Duplicate localFirst runtime/);

    reg.freeze();
    expect(reg.isFrozen()).toBe(true);
    expect(() => reg.module(makeManifest({ module_id: 'late', capabilities: ['local-first.export'] }))).toThrow(/frozen/);
    expect(() => reg.localFirst({ exports: { propose: async () => ({ payload: '', destination: '', mode: 'M3', digest: '' }) } })).toThrow(
      /frozen/,
    );
  });

  it('has community defaults that register nothing and leave web slots empty', () => {
    const reg = new CommercialModuleRegistry();
    registerCommercialModules(reg);
    expect(reg.modules()).toEqual([]);
    expect(reg.providers()).toEqual({});
    expect(webExtensions.app?.upgrade).toBeUndefined();
    expect(webExtensions.settings?.features).toBeUndefined();
    expect(webExtensions.sealed?.workspacePanel).toBeUndefined();
    expect(webExtensions.sealed?.runtimeSettings).toBeUndefined();
    expect(new CommunityEntitlementService().grant('local-first', 'personal')).toBe('none');
  });
});

describe('OfflineEntitlementService (Ed25519)', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const otherKeys = generateKeyPairSync('ed25519');
  const installHash = createHash('sha256').update('install-pub-key').digest('hex');

  it('verifies a valid signed perpetual license and checks updates_until / security grace', () => {
    const token = makeSignedToken(privateKey);
    const svc = new OfflineEntitlementService({
      publicKeys: { 'k-2026': publicKey },
      token,
      installationKeyHash: installHash,
      buildDateMs: Date.parse('2026-06-01T00:00:00Z'),
    });
    expect(svc.grant('local-first', 'personal')).toBe('active');
    expect(svc.grant('local-first', 'team')).toBe('not-in-plan');
    expect(svc.grant('other-line', 'personal')).toBe('not-in-plan');

    // Build newer than updates_until is expired unless within securityGraceDays.
    const buildAfter = new OfflineEntitlementService({
      publicKeys: { 'k-2026': publicKey },
      token,
      buildDateMs: Date.parse('2027-02-01T00:00:00Z'),
      securityGraceDays: 0,
    });
    expect(buildAfter.grant('local-first', 'personal')).toBe('expired');

    const withSecurityGrace = new OfflineEntitlementService({
      publicKeys: { 'k-2026': publicKey },
      token,
      buildDateMs: Date.parse('2027-02-01T00:00:00Z'),
      securityGraceDays: 90,
    });
    expect(withSecurityGrace.grant('local-first', 'personal')).toBe('active');

    // H-5: missing buildDateMs fails closed when perpetual grant carries updates_until
    expect(
      new OfflineEntitlementService({
        publicKeys: { 'k-2026': publicKey },
        token,
      }).grant('local-first', 'personal'),
    ).toBe('expired');

    // H-5: perpetual grant with BOTH valid updates_until AND expired expires_at fails closed
    const dualToken = makeSignedToken(privateKey, {
      grants: [
        {
          line: 'local-first',
          tier: 'personal',
          term: 'perpetual',
          updates_until: '2027-01-01T00:00:00Z',
          expires_at: '2026-05-01T00:00:00Z',
        },
      ],
    });
    expect(
      new OfflineEntitlementService({
        publicKeys: { 'k-2026': publicKey },
        token: dualToken,
        buildDateMs: Date.parse('2026-06-01T00:00:00Z'),
        now: () => Date.parse('2026-06-01T00:00:00Z'),
      }).grant('local-first', 'personal'),
    ).toBe('expired');

    // H-5: negative or NaN grace days fail closed
    for (const badGrace of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(
        new OfflineEntitlementService({
          publicKeys: { 'k-2026': publicKey },
          token,
          buildDateMs: Date.parse('2026-06-01T00:00:00Z'),
          securityGraceDays: badGrace,
        }).grant('local-first', 'personal'),
      ).toBe('expired');
      expect(
        new OfflineEntitlementService({
          publicKeys: { 'k-2026': publicKey },
          token,
          buildDateMs: Date.parse('2026-06-01T00:00:00Z'),
          defaultSubscriptionGraceDays: badGrace,
        }).grant('local-first', 'personal'),
      ).toBe('expired');
    }

    // H-5: expectedIssuer and expectedAudience validation
    expect(
      new OfflineEntitlementService({
        publicKeys: { 'k-2026': publicKey },
        token,
        buildDateMs: Date.parse('2026-06-01T00:00:00Z'),
        expectedIssuer: 'harness-relay-licensing',
        expectedAudience: 'harness-relay',
      }).grant('local-first', 'personal'),
    ).toBe('active');
    expect(
      new OfflineEntitlementService({
        publicKeys: { 'k-2026': publicKey },
        token,
        buildDateMs: Date.parse('2026-06-01T00:00:00Z'),
        expectedIssuer: 'wrong-issuer',
      }).grant('local-first', 'personal'),
    ).toBe('invalid');
    expect(
      new OfflineEntitlementService({
        publicKeys: { 'k-2026': publicKey },
        token,
        buildDateMs: Date.parse('2026-06-01T00:00:00Z'),
        expectedAudience: 'wrong-audience',
      }).grant('local-first', 'personal'),
    ).toBe('invalid');
  });

  it('handles subscription expiry, 30-day grace period, and zero-grace trials', () => {
    const subToken = makeSignedToken(privateKey, {
      grants: [
        {
          line: 'local-first',
          tier: 'team',
          term: 'subscription',
          expires_at: '2026-06-01T00:00:00Z',
          grace_days: 30,
          seats: 5,
        },
      ],
    });
    // Before expiry -> active
    expect(
      new OfflineEntitlementService({
        publicKeys: { 'k-2026': publicKey },
        token: subToken,
        now: () => Date.parse('2026-05-15T00:00:00Z'),
      }).grant('local-first', 'team'),
    ).toBe('active');
    // Inside 30-day grace period -> active (SPLIT §6.2)
    expect(
      new OfflineEntitlementService({
        publicKeys: { 'k-2026': publicKey },
        token: subToken,
        now: () => Date.parse('2026-06-20T00:00:00Z'),
      }).grant('local-first', 'team'),
    ).toBe('active');
    // Past grace period -> expired
    expect(
      new OfflineEntitlementService({
        publicKeys: { 'k-2026': publicKey },
        token: subToken,
        now: () => Date.parse('2026-07-05T00:00:00Z'),
      }).grant('local-first', 'team'),
    ).toBe('expired');
    // Clock rollback defeated by highWaterMarkMs
    expect(
      new OfflineEntitlementService({
        publicKeys: { 'k-2026': publicKey },
        token: subToken,
        now: () => Date.parse('2026-05-01T00:00:00Z'),
        highWaterMarkMs: Date.parse('2026-07-05T00:00:00Z'),
      }).grant('local-first', 'team'),
    ).toBe('expired');

    // Trial has NO grace period even if grace_days is set in payload.
    const trialToken = makeSignedToken(privateKey, {
      grants: [
        {
          line: 'local-first',
          tier: 'trial',
          term: 'trial',
          expires_at: '2026-06-01T00:00:00Z',
          grace_days: 30,
        },
      ],
    });
    expect(
      new OfflineEntitlementService({
        publicKeys: { 'k-2026': publicKey },
        token: trialToken,
        now: () => Date.parse('2026-06-01T00:00:01Z'),
      }).grant('local-first', 'personal'),
    ).toBe('expired');
  });

  it('fails closed on missing token, tampered payload, wrong key, wrong install hash, or unknown schema', () => {
    expect(new OfflineEntitlementService({ publicKeys: { 'k-2026': publicKey }, token: null }).grant('local-first', 'personal')).toBe(
      'none',
    );

    const token = makeSignedToken(privateKey);
    // Tamper one character in payload
    const env = parseLicenseEnvelope(token)!;
    const tamperedBytes = Buffer.from(env.payloadBytes);
    tamperedBytes[0] = tamperedBytes[0]! ^ 0x01;
    const tampered = formatLicenseEnvelope(env.kid, tamperedBytes, env.signatureBytes);
    expect(new OfflineEntitlementService({ publicKeys: { 'k-2026': publicKey }, token: tampered }).grant('local-first', 'personal')).toBe(
      'invalid',
    );

    // Wrong public key
    expect(new OfflineEntitlementService({ publicKeys: { 'k-2026': otherKeys.publicKey }, token }).grant('local-first', 'personal')).toBe(
      'invalid',
    );

    // Wrong installation key hash
    expect(
      new OfflineEntitlementService({
        publicKeys: { 'k-2026': publicKey },
        token,
        installationKeyHash: '0'.repeat(64),
      }).grant('local-first', 'personal'),
    ).toBe('invalid');

    // Unknown schema_version -> invalid
    const futureSchema = makeSignedToken(privateKey, { schema_version: 2 as unknown as 1 });
    expect(
      new OfflineEntitlementService({ publicKeys: { 'k-2026': publicKey }, token: futureSchema }).grant('local-first', 'personal'),
    ).toBe('invalid');

    // Garbage token -> invalid
    expect(new OfflineEntitlementService({ publicKeys: { 'k-2026': publicKey }, token: 'garbage' }).grant('local-first', 'personal')).toBe(
      'invalid',
    );
  });
});

describe('CapabilitiesService & resolveCapability (SPLIT §6.1, §6.2)', () => {
  it('never imports src/server/extensions/server.ts in any src/server/privacy/ module (SPLIT §6.1 invariant)', () => {
    const privacyDir = join(__dirname, '..', 'src', 'server', 'privacy');
    const files = readdirSync(privacyDir).filter((f) => f.endsWith('.ts'));
    expect(files).toContain('capabilities.ts');
    for (const file of files) {
      const src = readFileSync(join(privacyDir, file), 'utf8');
      expect(src, file).not.toMatch(/(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"][^'"]*extensions\/server(?:\.ts|\.js)?['"]/);
    }
  });

  it('enforces all 5 ready conditions and maps every failure mode accurately', () => {
    const manifest = makeManifest();
    const base = {
      capability: 'local-first.sealed-runtime' as const,
      manifest,
      coreApiVersion: '1.0.0',
      grant: 'active' as const,
      platform: 'linux',
      platformGatePassed: true,
      health: { ok: true } as const,
    };

    expect(resolveCapability(base)).toEqual({ status: 'ready' });
    expect(isCapabilityReady(resolveCapability(base))).toBe(true);

    // 1. Unregistered / incompatible extension_api
    expect(resolveCapability({ ...base, manifest: undefined })).toEqual({ status: 'absent' });
    expect(resolveCapability({ ...base, capability: 'local-first.export' })).toEqual({ status: 'absent' });
    expect(resolveCapability({ ...base, manifest: makeManifest({ extension_api: '^2.0.0' }) })).toEqual({
      status: 'unhealthy',
      reason: 'version',
    });

    // 2. Package / ASAR / native binary integrity gate (Scheme 2)
    expect(resolveCapability({ ...base, integrityVerified: false })).toEqual({
      status: 'unhealthy',
      reason: 'integrity',
    });
    expect(isCapabilityReady(resolveCapability({ ...base, integrityVerified: false }))).toBe(false);

    // 3. Entitlement grants
    expect(resolveCapability({ ...base, grant: 'none' })).toEqual({ status: 'locked', reason: 'no-license' });
    expect(resolveCapability({ ...base, grant: 'expired' })).toEqual({ status: 'locked', reason: 'expired' });
    expect(resolveCapability({ ...base, grant: 'invalid' })).toEqual({ status: 'locked', reason: 'invalid' });
    expect(resolveCapability({ ...base, grant: 'not-in-plan' })).toEqual({ status: 'locked', reason: 'not-in-plan' });

    // 3. Platform checks (manifest.platforms AND core platform gate)
    expect(resolveCapability({ ...base, platform: 'darwin' })).toEqual({ status: 'unhealthy', reason: 'platform' });
    expect(resolveCapability({ ...base, platformGatePassed: false })).toEqual({ status: 'unhealthy', reason: 'platform' });

    // 4. Health / attestation
    expect(resolveCapability({ ...base, health: { ok: false, reason: 'attestation' } })).toEqual({
      status: 'unhealthy',
      reason: 'attestation',
    });
    expect(resolveCapability({ ...base, health: { ok: false, reason: 'runtime-down' } })).toEqual({
      status: 'unhealthy',
      reason: 'runtime-down',
    });
  });

  it('resolves all capabilities via CapabilitiesService and fails closed on missing providers or thrown probes', async () => {
    const reg = new CommercialModuleRegistry();
    reg.module(
      makeManifest({
        capabilities: [...LOCAL_FIRST_CAPABILITIES],
      }),
    );
    reg.localFirst({
      runtime: {
        prepareRun: async (req) => ({ profile: 'linux-netns', holderPid: 1, inferencePid: 2, workDir: req.workDir, mounts: [] }),
        healthCheck: async () => ({ ok: true }),
      },
    });
    reg.freeze();

    const activeEntitlements = { grant: () => 'active' as const };
    const svc = new CapabilitiesService({
      registry: reg,
      entitlements: activeEntitlements,
      platform: 'linux',
    });

    const states = await svc.all();
    expect(states['local-first.sealed-runtime']).toEqual({ status: 'ready' });
    expect(states['local-first.ledger-view']).toEqual({ status: 'ready' });
    // Cloud bridge & export lack registered providers -> runtime-down
    expect(states['local-first.cloud-bridge']).toEqual({ status: 'unhealthy', reason: 'runtime-down' });
    expect(states['local-first.export']).toEqual({ status: 'unhealthy', reason: 'runtime-down' });

    // On macOS, platform gate fails closed even with active license
    const macSvc = new CapabilitiesService({
      registry: reg,
      entitlements: activeEntitlements,
      platform: 'darwin',
    });
    expect(await macSvc.state('local-first.sealed-runtime')).toEqual({ status: 'unhealthy', reason: 'platform' });

    // Cross-platform pilot support: cloud-bridge, export, and ledger-view run on darwin & win32 while
    // sealed-runtime stays strictly Linux-only until macOS VM / Windows WSL2 attesters ship (LIC §7.2).
    const xplatReg = new CommercialModuleRegistry();
    xplatReg.module(
      makeManifest({
        platforms: ['linux', 'darwin', 'win32'],
        capabilities: [...LOCAL_FIRST_CAPABILITIES],
      }),
    );
    xplatReg.localFirst({
      runtime: {
        prepareRun: async () => {
          throw new Error('not called');
        },
        healthCheck: async () => ({ ok: true }),
      },
      cloudInput: { check: async () => ({ verdict: 'pass' }) },
      exports: {
        propose: async () => ({ payload: '{}', destination: 'cloud', mode: 'M3', digest: '0'.repeat(64) }),
      },
    });
    xplatReg.freeze();

    for (const plat of ['darwin', 'win32'] as const) {
      const svc = new CapabilitiesService({ registry: xplatReg, entitlements: activeEntitlements, platform: plat });
      expect(await svc.state('local-first.sealed-runtime')).toEqual({ status: 'unhealthy', reason: 'platform' });
      expect(await svc.state('local-first.cloud-bridge')).toEqual({ status: 'ready' });
      expect(await svc.state('local-first.export')).toEqual({ status: 'ready' });
      expect(await svc.state('local-first.ledger-view')).toEqual({ status: 'ready' });
    }
    const unknownSvc = new CapabilitiesService({ registry: xplatReg, entitlements: activeEntitlements, platform: 'freebsd' });
    for (const cap of LOCAL_FIRST_CAPABILITIES) {
      expect(await unknownSvc.state(cap)).toEqual({ status: 'unhealthy', reason: 'platform' });
    }
    expect(defaultPlatformGate('linux', 'local-first.sealed-runtime')).toBe(true);
    expect(defaultPlatformGate('darwin', 'local-first.sealed-runtime')).toBe(false);
    expect(defaultPlatformGate('win32', 'local-first.cloud-bridge')).toBe(true);
    expect(defaultPlatformGate('freebsd', 'local-first.cloud-bridge')).toBe(false);
    expect(await macSvc.isReady('local-first.sealed-runtime')).toBe(false);

    // Thrown healthCheck fails closed as runtime-down
    const throwingSvc = new CapabilitiesService({
      registry: reg,
      entitlements: activeEntitlements,
      platform: 'linux',
      healthCheck: async () => {
        throw new Error('probe crashed');
      },
    });
    expect(await throwingSvc.state('local-first.sealed-runtime')).toEqual({ status: 'unhealthy', reason: 'runtime-down' });

    // Failing or throwing integrityCheck fails closed as unhealthy('integrity') even with active license
    let healthCalled = false;
    const tamperedSvc = new CapabilitiesService({
      registry: reg,
      entitlements: activeEntitlements,
      platform: 'linux',
      integrityCheck: async () => false,
      healthCheck: async () => {
        healthCalled = true;
        return { ok: true };
      },
    });
    expect(await tamperedSvc.state('local-first.sealed-runtime')).toEqual({ status: 'unhealthy', reason: 'integrity' });
    expect(healthCalled).toBe(false);

    const throwingIntegritySvc = new CapabilitiesService({
      registry: reg,
      entitlements: activeEntitlements,
      platform: 'linux',
      integrityCheck: async () => {
        throw new Error('asar integrity check crashed');
      },
    });
    expect(await throwingIntegritySvc.state('local-first.sealed-runtime')).toEqual({ status: 'unhealthy', reason: 'integrity' });

    const requiredIntegritySvc = new CapabilitiesService({
      registry: reg,
      entitlements: activeEntitlements,
      platform: 'linux',
      requireIntegrityCheck: true,
    });
    expect(await requiredIntegritySvc.state('local-first.sealed-runtime')).toEqual({ status: 'unhealthy', reason: 'integrity' });
  });

  it('validates RELAY_SEALED_PORT strictly in readConfig and supports live readToken updates in OfflineEntitlementService', () => {
    const valid = readConfig({ RELAY_SEALED_PORT: '8799' });
    expect(valid.problems).toEqual([]);
    expect(valid.config.sealedPort).toBe(8799);

    const invalid = readConfig({ RELAY_SEALED_PORT: 'not-a-port' });
    expect(invalid.problems.some((p) => p.includes('RELAY_SEALED_PORT'))).toBe(true);

    const outOfRange = readConfig({ RELAY_SEALED_PORT: '70000' });
    expect(outOfRange.problems.some((p) => p.includes('RELAY_SEALED_PORT'))).toBe(true);

    const keys = generateKeyPairSync('ed25519');
    let currentToken: string | null = null;
    const svc = new OfflineEntitlementService({
      publicKeys: { k_dyn: keys.publicKey },
      readToken: () => currentToken,
      buildDateMs: Date.parse('2026-12-14T00:00:00Z'),
      now: () => Date.parse('2026-12-14T12:00:00Z'),
    });
    expect(svc.grant('local-first', 'personal')).toBe('none');
    currentToken = makeSignedToken(keys.privateKey, {}, 'k_dyn');
    expect(svc.grant('local-first', 'personal')).toBe('active');
  });
});
