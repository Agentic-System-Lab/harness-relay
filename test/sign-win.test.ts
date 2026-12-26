import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  buildJsignArgs,
  ensureJsignJar,
  extractTotpSeed,
  inspectPEBuffer,
  inspectPEFile,
  isTotpReuseError,
  JSIGN_SHA256,
  JSIGN_URL,
  maskSecrets,
  matchesExpectedSigner,
  msUntilNextTotpWindow,
  parseAuthenticodeJson,
  parseAuthenticodeSubjectCN,
  pathKey,
  planWinSignTargets,
  shouldRunWinSigning,
  signFilesWithJsign,
  validateWinSigningConfig,
  verifyFileSha256,
  verifySignedFiles,
} from '../scripts/sign-win';
import { releaseStep } from './workflow-steps';

const dir = mkdtempSync(join(tmpdir(), 'relay-sign-win-test-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Builds a minimal valid Windows PE32 (`0x10b`) or PE32+ (`0x20b`) binary buffer. */
function makePE(optMagic: 0x010b | 0x020b = 0x020b, peOffset = 0x80): Buffer {
  const buf = Buffer.alloc(peOffset + 48);
  buf[0] = 0x4d; // 'M'
  buf[1] = 0x5a; // 'Z'
  buf.writeUInt32LE(peOffset, 0x3c);
  buf[peOffset] = 0x50; // 'P'
  buf[peOffset + 1] = 0x45; // 'E'
  buf[peOffset + 2] = 0x00;
  buf[peOffset + 3] = 0x00;
  buf.writeUInt16LE(optMagic, peOffset + 24);
  return buf;
}

const VALID_SEED = 'JBSWY3DPEHPK3PXPJBSWY3DP';
const VALID_OTPAUTH = `otpauth://totp/Certum:dev@example.com?issuer=Certum&secret=${VALID_SEED}&algorithm=SHA1`;

const VALID_ENV: NodeJS.ProcessEnv = {
  CERTUM_CERT_ALIAS: 'Chih-Yu Yeh',
  CERTUM_EMAIL: 'dev@example.com',
  CERTUM_TOTP_SECRET: VALID_SEED,
};

describe('Windows Certum SimplySign configuration validation', () => {
  it('disables signing when CERTUM_CERT_ALIAS and all other Certum settings are empty', () => {
    expect(validateWinSigningConfig({})).toEqual({ ok: true, value: { configured: false, enabled: false } });
    expect(validateWinSigningConfig({ CERTUM_CERT_ALIAS: '   ', CERTUM_EMAIL: '', CERTUM_TOTP_SECRET: '' })).toEqual({
      ok: true,
      value: { configured: false, enabled: false },
    });
  });

  it('refuses partial secrets or card settings when CERTUM_CERT_ALIAS is missing', () => {
    const res = validateWinSigningConfig({ CERTUM_EMAIL: 'dev@example.com', CERTUM_CARD: '1234567890123456' });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain('CERTUM_EMAIL');
      expect(res.error).toContain('CERTUM_CARD');
      expect(res.error).toContain('CERTUM_CERT_ALIAS');
    }
  });

  it('validates alias, email, TOTP seed (raw or otpauth URI), optional card, and skips RCs', () => {
    const finalOk = validateWinSigningConfig({ ...VALID_ENV, CERTUM_CARD: '1234567890123456' }, { prerelease: false });
    expect(finalOk).toEqual({
      ok: true,
      value: {
        configured: true,
        enabled: true,
        alias: 'Chih-Yu Yeh',
        card: '1234567890123456',
        email: 'dev@example.com',
        totpSeed: VALID_SEED,
      },
    });

    // Release candidates are NEVER signed even when Certum is configured.
    const rcOk = validateWinSigningConfig(VALID_ENV, { prerelease: true });
    expect(rcOk).toEqual({
      ok: true,
      value: {
        configured: true,
        enabled: false,
        alias: 'Chih-Yu Yeh',
        email: 'dev@example.com',
        totpSeed: VALID_SEED,
      },
    });

    // Accepts otpauth:// URI and normalizes spaces/hyphens/case.
    const uriOk = validateWinSigningConfig({ ...VALID_ENV, CERTUM_TOTP_SECRET: VALID_OTPAUTH }, { prerelease: false });
    expect(uriOk.ok).toBe(true);
    if (uriOk.ok && uriOk.value.configured) {
      expect(uriOk.value.totpSeed).toBe(VALID_SEED);
      expect(uriOk.value.enabled).toBe(true);
    }

    expect(shouldRunWinSigning(true, false)).toBe(true);
    expect(shouldRunWinSigning(true, true)).toBe(false);
    expect(shouldRunWinSigning(false, false)).toBe(false);
    expect(shouldRunWinSigning(false, true)).toBe(false);
  });

  it('rejects missing secrets and malformed alias, email, TOTP seed, or card number', () => {
    const missing = validateWinSigningConfig({ CERTUM_CERT_ALIAS: 'Chih-Yu Yeh', CERTUM_EMAIL: 'dev@example.com' });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error).toContain('CERTUM_TOTP_SECRET');

    expect(validateWinSigningConfig({ ...VALID_ENV, CERTUM_CERT_ALIAS: 'bad|pipe' }).ok).toBe(false);
    expect(validateWinSigningConfig({ ...VALID_ENV, CERTUM_CERT_ALIAS: 'bad\nline' }).ok).toBe(false);
    expect(validateWinSigningConfig({ ...VALID_ENV, CERTUM_EMAIL: 'not-an-email' }).ok).toBe(false);
    expect(validateWinSigningConfig({ ...VALID_ENV, CERTUM_EMAIL: 'a|b@example.com' }).ok).toBe(false);
    expect(validateWinSigningConfig({ ...VALID_ENV, CERTUM_TOTP_SECRET: 'TOOSHORT' }).ok).toBe(false);
    expect(validateWinSigningConfig({ ...VALID_ENV, CERTUM_TOTP_SECRET: '0189018901890189' }).ok).toBe(false);
    expect(validateWinSigningConfig({ ...VALID_ENV, CERTUM_TOTP_SECRET: 'otpauth://totp/Certum?issuer=Certum' }).ok).toBe(false);
    expect(validateWinSigningConfig({ ...VALID_ENV, CERTUM_CARD: '12345' }).ok).toBe(false);
    expect(validateWinSigningConfig({ ...VALID_ENV, CERTUM_CARD: '123456789012345a' }).ok).toBe(false);
  });

  it('normalizes Base32 TOTP seeds from raw strings and otpauth:// URIs, stripping padding and rejecting invalid RFC 4648 lengths', () => {
    expect(extractTotpSeed('jbsw y3dp-ehpk 3pxp===')).toEqual({ ok: true, value: 'JBSWY3DPEHPK3PXP' });
    expect(extractTotpSeed(`otpauth://totp/Certum?secret=${encodeURIComponent('jbswy3dp-ehpk3pxp==')}`)).toEqual({
      ok: true,
      value: 'JBSWY3DPEHPK3PXP',
    });
    // Impossible RFC 4648 unpadded Base32 lengths (length % 8 in {1, 3, 6}, e.g. 17, 19, 22).
    expect(extractTotpSeed('A'.repeat(17)).ok).toBe(false);
    expect(extractTotpSeed('A'.repeat(19)).ok).toBe(false);
    expect(extractTotpSeed('A'.repeat(22)).ok).toBe(false);
    // Valid RFC 4648 unpadded Base32 lengths (16, 18, 20, 21, 23, 24).
    for (const len of [16, 18, 20, 21, 23, 24]) {
      expect(extractTotpSeed('A'.repeat(len)), `len=${len}`).toEqual({ ok: true, value: 'A'.repeat(len) });
    }
    expect(extractTotpSeed('').ok).toBe(false);
    expect(extractTotpSeed('otpauth://[bad').ok).toBe(false);
  });
});

describe('PE inspection, Authenticode parsing, and Jsign invocation helpers', () => {
  it('identifies PE32 and PE32+ binaries and ignores scripts, Mach-O, and malformed files', () => {
    expect(inspectPEBuffer(makePE(0x010b))).toBe('pe');
    expect(inspectPEBuffer(makePE(0x020b))).toBe('pe');
    expect(inspectPEBuffer(Buffer.from('not a PE binary'))).toBeUndefined();
    const badMagic = makePE(0x020b);
    badMagic.writeUInt16LE(0x9999, 0x80 + 24);
    expect(inspectPEBuffer(badMagic)).toBeUndefined();
    const badSig = makePE(0x020b);
    badSig[0x80] = 0x00;
    expect(inspectPEBuffer(badSig)).toBeUndefined();

    const pePath = join(dir, 'sample.exe');
    writeFileSync(pePath, makePE(0x020b));
    expect(inspectPEFile(pePath)).toBe('pe');

    const txtPath = join(dir, 'readme.exe');
    writeFileSync(txtPath, 'plain text pretending to be exe');
    expect(inspectPEFile(txtPath)).toBeUndefined();
  });

  it('plans PE targets recursively while ignoring non-PE files, non-PE extensions, and symlinks', () => {
    const appDir = join(dir, 'win-unpacked');
    mkdirSync(join(appDir, 'resources', 'server', 'node_modules', '@napi-rs', 'keyring-win32-x64-msvc'), { recursive: true });
    const mainExe = join(appDir, 'Harness Relay.exe');
    const ffmpegDll = join(appDir, 'ffmpeg.dll');
    const keyringNode = join(appDir, 'resources', 'server', 'node_modules', '@napi-rs', 'keyring-win32-x64-msvc', 'keyring.node');
    const fakeExe = join(appDir, 'fake.exe');
    const jsFile = join(appDir, 'resources', 'server', 'server.mjs');
    const peWithOtherExt = join(appDir, 'data.bin');

    writeFileSync(mainExe, makePE(0x020b));
    writeFileSync(ffmpegDll, makePE(0x020b));
    writeFileSync(keyringNode, makePE(0x020b));
    writeFileSync(fakeExe, 'not a pe');
    writeFileSync(jsFile, 'console.log(1);\n');
    writeFileSync(peWithOtherExt, makePE(0x020b));
    try {
      symlinkSync(mainExe, join(appDir, 'link.exe'));
    } catch {
      /* Windows without symlink privilege */
    }

    const targets = planWinSignTargets(appDir);
    expect(targets).toEqual([mainExe, ffmpegDll, keyringNode].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  });

  it('parses X.509 Subject CN values including quoted commas and validates signer identity fail-closed', () => {
    expect(parseAuthenticodeSubjectCN('CN=Chih-Yu Yeh, L=Taipei, C=TW')).toBe('Chih-Yu Yeh');
    expect(parseAuthenticodeSubjectCN('C=TW, CN="Open Source Developer, Chih-Yu Yeh", O=Individual')).toBe(
      'Open Source Developer, Chih-Yu Yeh',
    );
    expect(parseAuthenticodeSubjectCN('CN="Quoted ""Name""", C=TW')).toBe('Quoted "Name"');
    expect(parseAuthenticodeSubjectCN('O=No Common Name, C=TW')).toBeUndefined();

    const validSig = {
      path: 'app.exe',
      status: 'Valid',
      subject: 'CN=Chih-Yu Yeh, L=Taipei, C=TW',
      thumbprint: 'AABBCCDDEEFF00112233445566778899AABBCCDD',
      hasTimestamp: true,
    };
    expect(matchesExpectedSigner(validSig, 'Chih-Yu Yeh')).toEqual({ ok: true });
    expect(matchesExpectedSigner(validSig, 'chih-yu yeh')).toEqual({ ok: true });
    expect(matchesExpectedSigner(validSig, 'aabbccddeeff00112233445566778899aabbccdd')).toEqual({ ok: true });

    // Rejects wrong CN, prefix-only thumbprint, missing timestamp, and non-Valid status.
    expect(matchesExpectedSigner(validSig, 'Other Person').ok).toBe(false);
    expect(matchesExpectedSigner(validSig, 'AABBCCDD').ok).toBe(false);
    expect(matchesExpectedSigner({ ...validSig, hasTimestamp: false }, 'Chih-Yu Yeh').ok).toBe(false);
    expect(matchesExpectedSigner({ ...validSig, status: 'NotSigned' }, 'Chih-Yu Yeh').ok).toBe(false);
    expect(matchesExpectedSigner({ ...validSig, status: 'HashMismatch' }, 'Chih-Yu Yeh').ok).toBe(false);
  });

  it('builds Jsign arguments with file: storepass (never secrets in argv) and masks secrets in output', () => {
    const args = buildJsignArgs({
      jarPath: '/tmp/jsign-7.7.jar',
      passFile: '/tmp/storepass.txt',
      alias: 'Chih-Yu Yeh',
      card: '1234567890123456',
      files: ['a.exe', 'b.exe'],
    });
    expect(args).toContain('--storetype');
    expect(args).toContain('CERTUMCLOUD');
    expect(args).toContain('file:/tmp/storepass.txt');
    expect(args).toContain('--keystore');
    expect(args).toContain('1234567890123456');
    expect(args).toContain('--tsmode');
    expect(args).toContain('RFC3161');
    expect(args).toContain('--replace');
    expect(args.join(' ')).not.toContain(VALID_SEED);
    expect(args.join(' ')).not.toContain('dev@example.com');

    expect(maskSecrets(`Error for dev@example.com|${VALID_SEED}`, [`dev@example.com|${VALID_SEED}`, VALID_SEED, 'dev@example.com'])).toBe(
      'Error for [REDACTED]',
    );
    expect(isTotpReuseError('HTTP 401 Unauthorized: invalid one-time password')).toBe(true);
    expect(isTotpReuseError('java.io.FileNotFoundException: missing.exe')).toBe(false);
    expect(msUntilNextTotpWindow(10_000, 2_000)).toBe(22_000);
    expect(msUntilNextTotpWindow(29_500, 2_000)).toBe(2_500);
  });

  it('parses single-item and multi-item Authenticode JSON and verifies signed files fail-closed', () => {
    const single = parseAuthenticodeJson(
      JSON.stringify({
        path: '/tmp/a.exe',
        status: 'Valid',
        subject: 'CN=Chih-Yu Yeh, C=TW',
        thumbprint: 'AABBCCDDEEFF00112233445566778899AABBCCDD',
        hasTimestamp: true,
      }),
    );
    expect(single).toHaveLength(1);
    expect(single[0]!.status).toBe('Valid');

    const multi = parseAuthenticodeJson(
      JSON.stringify([
        { path: '/tmp/a.exe', status: 'Valid', subject: 'CN=Chih-Yu Yeh', hasTimestamp: true },
        { path: '/tmp/b.exe', status: 'NotSigned', hasTimestamp: false },
      ]),
    );
    expect(multi).toHaveLength(2);
    expect(() => parseAuthenticodeJson('   ')).toThrow(/empty output/);

    expect(pathKey('C:\\App\\Relay.exe', 'win32')).toBe(pathKey('c:\\app\\relay.exe', 'win32'));

    const f1 = join(dir, 'v1.exe');
    const f2 = join(dir, 'v2.exe');
    expect(() =>
      verifySignedFiles([f1, f2], 'Chih-Yu Yeh', () => [
        { path: f1, status: 'Valid', subject: 'CN=Chih-Yu Yeh, C=TW', hasTimestamp: true },
        { path: f2, status: 'Valid', subject: 'CN=Chih-Yu Yeh, C=TW', hasTimestamp: true },
      ]),
    ).not.toThrow();

    expect(() =>
      verifySignedFiles([f1, f2], 'Chih-Yu Yeh', () => [
        { path: f1, status: 'Valid', subject: 'CN=Chih-Yu Yeh, C=TW', hasTimestamp: true },
      ]),
    ).toThrow(/No Authenticode verification result/);

    expect(() =>
      verifySignedFiles([f1], 'Chih-Yu Yeh', () => [{ path: f1, status: 'Valid', subject: 'CN=Other, C=US', hasTimestamp: true }]),
    ).toThrow(/Authenticode verification failed/);
  });

  it.skipIf(process.platform === 'win32')(
    'retries once on Certum single-use TOTP rejection and redacts credentials from Jsign error output',
    async () => {
      const stateFile = join(dir, 'fake-java-attempts.txt');
      const fakeJava = join(dir, 'fake-java.sh');
      writeFileSync(
        fakeJava,
        [
          '#!/bin/sh',
          `count=$(cat "${stateFile}" 2>/dev/null || echo 0)`,
          'count=$((count + 1))',
          `echo "$count" > "${stateFile}"`,
          'if [ "$count" -eq 1 ]; then',
          `  echo "Certum authentication failed for dev@example.com|${VALID_SEED}: one-time password already used" >&2`,
          '  exit 1',
          'fi',
          'exit 0',
        ].join('\n'),
      );
      chmodSync(fakeJava, 0o755);

      const sleeps: number[] = [];
      await signFilesWithJsign({
        files: [join(dir, 'sample.exe')],
        config: { configured: true, enabled: true, alias: 'Chih-Yu Yeh', email: 'dev@example.com', totpSeed: VALID_SEED },
        jarPath: join(dir, 'fake.jar'),
        javaBin: fakeJava,
        sleepImpl: async (ms) => {
          sleeps.push(ms);
        },
      });
      expect(sleeps).toHaveLength(1);
      expect(readFileSync(stateFile, 'utf8').trim()).toBe('2');

      // Permanent failure must redact credentials from thrown error.
      const failJava = join(dir, 'fail-java.sh');
      writeFileSync(failJava, `#!/bin/sh\necho "Fatal error for dev@example.com|${VALID_SEED}" >&2\nexit 1\n`);
      chmodSync(failJava, 0o755);
      const err = await signFilesWithJsign({
        files: [join(dir, 'sample.exe')],
        config: { configured: true, enabled: true, alias: 'Chih-Yu Yeh', email: 'dev@example.com', totpSeed: VALID_SEED },
        jarPath: join(dir, 'fake.jar'),
        javaBin: failJava,
        sleepImpl: async () => undefined,
      }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toContain('[REDACTED]');
      expect((err as Error).message).not.toContain(VALID_SEED);
      expect((err as Error).message).not.toContain('dev@example.com');
    },
  );

  it('verifies pinned Jsign JAR SHA-256 checksums and fails closed on tampering', async () => {
    expect(JSIGN_URL).toContain('jsign-7.7.jar');
    expect(JSIGN_SHA256).toMatch(/^[0-9a-f]{64}$/);

    const content = Buffer.from('fake-jsign-jar-bytes');
    const hash = createHash('sha256').update(content).digest('hex');
    const jarPath = join(dir, 'jsign-test.jar');
    const fakeFetch = (async () => new Response(content, { status: 200 })) as typeof fetch;

    const downloaded = await ensureJsignJar(jarPath, {
      url: 'https://example.test/jsign.jar',
      expectedSha256: hash,
      fetchImpl: fakeFetch,
    });
    expect(downloaded).toBe(jarPath);
    expect(() => verifyFileSha256(jarPath, hash)).not.toThrow();
    expect(() => verifyFileSha256(jarPath, '0'.repeat(64))).toThrow(/SHA-256 mismatch/);

    const badJarPath = join(dir, 'jsign-bad.jar');
    await expect(
      ensureJsignJar(badJarPath, {
        url: 'https://example.test/jsign.jar',
        expectedSha256: 'f'.repeat(64),
        fetchImpl: fakeFetch,
      }),
    ).rejects.toThrow(/failed SHA-256 check/);
  });
});

describe.skipIf(process.platform === 'win32')('the Release workflow Windows signing check step, run', () => {
  const runWinSigning = (env: Record<string, string>) => {
    const out = join(dir, `win-out-${Math.random().toString(36).slice(2)}`);
    writeFileSync(out, '');
    const r = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', releaseStep('Check Windows signing configuration')], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', GITHUB_OUTPUT: out, PRERELEASE: 'false', ...env },
    });
    const output = readFileSync(out, 'utf8');
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, output };
  };

  it('disables Windows signing when unconfigured, enables it on final releases, and skips it on release candidates', () => {
    const off = runWinSigning({});
    expect(off.status).toBe(0);
    expect(off.output).toBe('configured=false\nenabled=false\n');

    const onFinal = runWinSigning({ ...(VALID_ENV as Record<string, string>), PRERELEASE: 'false' });
    expect(onFinal.status).toBe(0);
    expect(onFinal.output).toBe('configured=true\nenabled=true\n');

    // RC must stay unsigned (enabled=false) even when Certum secrets are configured!
    const onRc = runWinSigning({ ...(VALID_ENV as Record<string, string>), PRERELEASE: 'true' });
    expect(onRc.status).toBe(0);
    expect(onRc.output).toBe('configured=true\nenabled=false\n');
    expect(onRc.stdout).toContain('skipped for release candidates');

    // Accepts otpauth:// URI (including %2D hyphens) and optional 16-digit card number.
    const onUri = runWinSigning({
      ...(VALID_ENV as Record<string, string>),
      CERTUM_TOTP_SECRET: 'otpauth://totp/Certum?secret=JBSW%2DY3DP%2DEHPK%2D3PXP',
      CERTUM_CARD: '1234567890123456',
      PRERELEASE: 'false',
    });
    expect(onUri.status).toBe(0);
    expect(onUri.output).toBe('configured=true\nenabled=true\n');
  });

  it('fails fast on partial secrets, missing secrets, or malformed Certum fields (even on RCs)', () => {
    const partial = runWinSigning({ CERTUM_EMAIL: 'dev@example.com', PRERELEASE: 'true' });
    expect(partial.status).toBe(1);
    expect(partial.stdout).toContain('CERTUM_CERT_ALIAS');

    const missing = runWinSigning({ CERTUM_CERT_ALIAS: 'Chih-Yu Yeh', CERTUM_EMAIL: 'dev@example.com' });
    expect(missing.status).toBe(1);
    expect(missing.stdout).toContain('CERTUM_TOTP_SECRET');

    expect(runWinSigning({ ...(VALID_ENV as Record<string, string>), CERTUM_CERT_ALIAS: 'bad|pipe' }).status).toBe(1);
    expect(runWinSigning({ ...(VALID_ENV as Record<string, string>), CERTUM_EMAIL: 'nope' }).status).toBe(1);
    expect(runWinSigning({ ...(VALID_ENV as Record<string, string>), CERTUM_TOTP_SECRET: 'short' }).status).toBe(1);
    expect(runWinSigning({ ...(VALID_ENV as Record<string, string>), CERTUM_TOTP_SECRET: 'A'.repeat(17) }).status).toBe(1);
    expect(runWinSigning({ ...(VALID_ENV as Record<string, string>), CERTUM_TOTP_SECRET: 'A'.repeat(19) }).status).toBe(1);
    expect(runWinSigning({ ...(VALID_ENV as Record<string, string>), CERTUM_TOTP_SECRET: 'A'.repeat(22) }).status).toBe(1);
    expect(
      runWinSigning({ ...(VALID_ENV as Record<string, string>), CERTUM_TOTP_SECRET: 'otpauth://totp/Certum?issuer=Certum' }).status,
    ).toBe(1);
    expect(runWinSigning({ ...(VALID_ENV as Record<string, string>), CERTUM_TOTP_SECRET: 'otpauth://totp/Certum?secret' }).status).toBe(1);
    expect(runWinSigning({ ...(VALID_ENV as Record<string, string>), CERTUM_CARD: '1234' }).status).toBe(1);
    // Unexpected or empty PRERELEASE fails closed instead of silently signing.
    expect(runWinSigning({ ...(VALID_ENV as Record<string, string>), PRERELEASE: '' }).status).toBe(1);
    expect(runWinSigning({ ...(VALID_ENV as Record<string, string>), PRERELEASE: 'maybe' }).status).toBe(1);
  });
});
