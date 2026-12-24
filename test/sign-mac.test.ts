import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  decodeApiKey,
  decodeBase64Secret,
  findDeveloperIdIdentity,
  inspectMachOFile,
  inspectSingleMachO,
  parseTeamIdentifier,
  planMacSignTargets,
  resignMacDmg,
  validateMacSigningConfig,
} from '../scripts/sign-mac';
import { releaseStep } from './workflow-steps';

const dir = mkdtempSync(join(tmpdir(), 'relay-sign-mac-test-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Builds a minimal 64-bit little-endian Mach-O header buffer (`filetype`: 2=MH_EXECUTE, 6=MH_DYLIB, 8=MH_BUNDLE). */
function machO64LE(filetype: number): Buffer {
  const buf = Buffer.alloc(32);
  buf.writeUInt32BE(0xcffaedfe, 0);
  buf.writeUInt32LE(filetype, 12);
  return buf;
}

/** Builds a minimal single-arch Mach-O header buffer for any of the four Mach-O magic values. */
function machO(magic: number, filetype: number, littleEndian: boolean): Buffer {
  const buf = Buffer.alloc(32);
  buf.writeUInt32BE(magic, 0);
  if (littleEndian) buf.writeUInt32LE(filetype, 12);
  else buf.writeUInt32BE(filetype, 12);
  return buf;
}

/** Builds a minimal 32-bit fat Mach-O buffer wrapping a single 64-bit LE slice at offset 32. */
function fatMachO(filetype: number): Buffer {
  const buf = Buffer.alloc(64);
  buf.writeUInt32BE(0xcafebabe, 0);
  buf.writeUInt32BE(1, 4); // nfat_arch = 1
  buf.writeUInt32BE(32, 16); // slice offset = 32
  machO64LE(filetype).copy(buf, 32);
  return buf;
}

/** Builds a minimal 64-bit fat Mach-O buffer wrapping a single 64-bit LE slice at offset 48. */
function fatMachO64(filetype: number): Buffer {
  const buf = Buffer.alloc(80);
  buf.writeUInt32BE(0xcafebabf, 0);
  buf.writeUInt32BE(1, 4); // nfat_arch = 1
  buf.writeBigUInt64BE(48n, 16); // slice offset = 48
  machO64LE(filetype).copy(buf, 48);
  return buf;
}

const VALID_ENV: NodeJS.ProcessEnv = {
  APPLE_TEAM_ID: 'ABCDE12345',
  APPLE_CERT_P12: Buffer.from('fake-p12').toString('base64'),
  APPLE_CERT_PASSWORD: 'secret-password',
  APPLE_API_KEY: '-----BEGIN PRIVATE KEY-----\nMIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEH\n-----END PRIVATE KEY-----',
  APPLE_API_KEY_ID: 'AB12CD34EF',
  APPLE_API_ISSUER: '12345678-1234-1234-1234-1234567890ab',
};

describe('macOS signing configuration validation', () => {
  it('disables signing when APPLE_TEAM_ID and all secrets are empty', () => {
    expect(validateMacSigningConfig({})).toEqual({ ok: true, value: { enabled: false } });
    expect(validateMacSigningConfig({ APPLE_TEAM_ID: '   ', APPLE_CERT_P12: '' })).toEqual({ ok: true, value: { enabled: false } });
  });

  it('refuses partial secrets when APPLE_TEAM_ID is missing', () => {
    const res = validateMacSigningConfig({ APPLE_CERT_P12: 'abc', APPLE_API_KEY_ID: 'AB12CD34EF' });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain('APPLE_CERT_P12');
      expect(res.error).toContain('APPLE_API_KEY_ID');
      expect(res.error).toContain('APPLE_TEAM_ID');
    }
  });

  it('validates Team ID, required secrets, API Key ID and Issuer UUID when enabled', () => {
    const ok = validateMacSigningConfig({ ...VALID_ENV, APPLE_CERT_PASSWORD: '  keep spaces  ' });
    expect(ok.ok).toBe(true);
    if (ok.ok && ok.value.enabled) {
      expect(ok.value.teamId).toBe('ABCDE12345');
      expect(ok.value.apiKeyId).toBe('AB12CD34EF');
      expect(ok.value.certPassword).toBe('  keep spaces  ');
    }

    const badTeam = validateMacSigningConfig({ ...VALID_ENV, APPLE_TEAM_ID: 'abcde12345' });
    expect(badTeam.ok).toBe(false);

    const missing = validateMacSigningConfig({ APPLE_TEAM_ID: 'ABCDE12345', APPLE_CERT_P12: 'YQ==' });
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error).toContain('APPLE_CERT_PASSWORD');
      expect(missing.error).toContain('APPLE_API_KEY');
      expect(missing.error).toContain('APPLE_API_KEY_ID');
      expect(missing.error).toContain('APPLE_API_ISSUER');
    }

    expect(validateMacSigningConfig({ ...VALID_ENV, APPLE_API_KEY_ID: 'bad!' }).ok).toBe(false);
    expect(validateMacSigningConfig({ ...VALID_ENV, APPLE_API_ISSUER: 'not-a-uuid' }).ok).toBe(false);
  });

  it('decodes base64 secrets and raw or base64 PEM API keys', () => {
    expect(decodeBase64Secret('  Zm9v\nYmFy  ', 'X').toString('utf8')).toBe('foobar');
    expect(() => decodeBase64Secret('not!base64', 'X')).toThrow(/not valid base64/);

    const pem = '-----BEGIN PRIVATE KEY-----\nABC\n-----END PRIVATE KEY-----';
    expect(decodeApiKey(pem).toString('utf8')).toBe(`${pem}\n`);
    expect(decodeApiKey(Buffer.from(pem).toString('base64')).toString('utf8')).toBe(`${pem}\n`);
    expect(() => decodeApiKey('-----BEGIN PRIVATE KEY-----\nABC')).toThrow(/missing its END marker/);
    expect(() => decodeApiKey(Buffer.from('hello world').toString('base64'))).toThrow(/PEM private key/);
  });

  it('parses TeamIdentifier from codesign output and Developer ID identities from security output', () => {
    expect(parseTeamIdentifier('Authority=Developer ID Application: Alice (ABCDE12345)\nTeamIdentifier=ABCDE12345\n')).toBe('ABCDE12345');
    expect(parseTeamIdentifier('Signature=adhoc\nTeamIdentifier=not set\n')).toBeUndefined();

    const findOut = [
      '  1) 1111111111111111111111111111111111111111 "Apple Development: Alice (OTHER00001)"',
      '  2) 2222222222222222222222222222222222222222 "Developer ID Application: Other Org (OTHER00001)"',
      '  3) AABBCCDDEEFF00112233445566778899AABBCCDD "Developer ID Application: ChihYu Yeh (ABCDE12345)"',
      '     3 valid identities found',
    ].join('\n');
    expect(findDeveloperIdIdentity(findOut, 'ABCDE12345')).toEqual({
      hash: 'AABBCCDDEEFF00112233445566778899AABBCCDD',
      name: 'Developer ID Application: ChihYu Yeh (ABCDE12345)',
    });
    expect(findDeveloperIdIdentity(findOut, 'ZZZZZ99999')).toBeUndefined();
  });
});

describe('Mach-O inspection and inside-out signing plan', () => {
  it('identifies Mach-O executables and libraries, and ignores non-signable objects, non-Mach-O and Java class files', () => {
    // 64-bit LE, 32-bit LE, 32-bit BE, 64-bit BE
    expect(inspectSingleMachO(machO64LE(2))).toBe('executable');
    expect(inspectSingleMachO(machO64LE(6))).toBe('library');
    expect(inspectSingleMachO(machO64LE(8))).toBe('library');
    expect(inspectSingleMachO(machO(0xcefaedfe, 2, true))).toBe('executable');
    expect(inspectSingleMachO(machO(0xcefaedfe, 6, true))).toBe('library');
    expect(inspectSingleMachO(machO(0xfeedface, 2, false))).toBe('executable');
    expect(inspectSingleMachO(machO(0xfeedfacf, 6, false))).toBe('library');
    // Non-signable Mach-O filetypes (MH_OBJECT=1, MH_CORE=4, MH_DSYM=10) are ignored.
    expect(inspectSingleMachO(machO64LE(1))).toBeUndefined();
    expect(inspectSingleMachO(machO64LE(4))).toBeUndefined();
    expect(inspectSingleMachO(machO64LE(10))).toBeUndefined();
    expect(inspectSingleMachO(Buffer.from('#!/bin/sh\necho hi\n'))).toBeUndefined();

    const fatExec = join(dir, 'fat-exec');
    writeFileSync(fatExec, fatMachO(2));
    expect(inspectMachOFile(fatExec)).toBe('executable');

    const fatLib = join(dir, 'fat-lib.dylib');
    writeFileSync(fatLib, fatMachO(6));
    expect(inspectMachOFile(fatLib)).toBe('library');

    const fat64Exec = join(dir, 'fat64-exec');
    writeFileSync(fat64Exec, fatMachO64(2));
    expect(inspectMachOFile(fat64Exec)).toBe('executable');

    // Java .class file: 0xcafebabe followed by minor=0, major=52 (0x00000034 = 52 > 20).
    const javaClass = join(dir, 'Main.class');
    const cls = Buffer.alloc(32);
    cls.writeUInt32BE(0xcafebabe, 0);
    cls.writeUInt32BE(52, 4);
    writeFileSync(javaClass, cls);
    expect(inspectMachOFile(javaClass)).toBeUndefined();
  });

  it('plans inside-out signing targets skipping bundle main binaries and symlinks', () => {
    const app = join(dir, 'Sample.app');
    mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true });
    mkdirSync(join(app, 'Contents', 'Resources', 'server', 'node_modules', '@napi-rs', 'keyring'), { recursive: true });
    mkdirSync(join(app, 'Contents', 'Frameworks', 'Core.framework', 'Versions', 'A', 'Libraries'), { recursive: true });
    mkdirSync(join(app, 'Contents', 'Frameworks', 'Core.framework', 'Versions', 'A', 'Helpers'), { recursive: true });
    mkdirSync(join(app, 'Contents', 'Frameworks', 'Flat.framework'), { recursive: true });
    mkdirSync(join(app, 'Contents', 'Frameworks', 'Sample Helper.app', 'Contents', 'MacOS'), { recursive: true });
    mkdirSync(join(app, 'Contents', 'Frameworks', 'Sample Helper.app', 'Contents', 'XPCServices', 'Worker.xpc', 'Contents', 'MacOS'), {
      recursive: true,
    });
    mkdirSync(join(app, 'Contents', 'PlugIns', 'Extra.plugin', 'Contents', 'MacOS'), { recursive: true });

    // Main binaries of bundles (signed by signing their enclosing bundle).
    writeFileSync(join(app, 'Contents', 'MacOS', 'Sample'), machO64LE(2));
    writeFileSync(join(app, 'Contents', 'Frameworks', 'Core.framework', 'Versions', 'A', 'Core'), machO64LE(6));
    writeFileSync(join(app, 'Contents', 'Frameworks', 'Flat.framework', 'Flat'), machO64LE(6));
    writeFileSync(join(app, 'Contents', 'Frameworks', 'Sample Helper.app', 'Contents', 'MacOS', 'Sample Helper'), machO64LE(2));
    writeFileSync(
      join(app, 'Contents', 'Frameworks', 'Sample Helper.app', 'Contents', 'XPCServices', 'Worker.xpc', 'Contents', 'MacOS', 'Worker'),
      machO64LE(2),
    );
    writeFileSync(join(app, 'Contents', 'PlugIns', 'Extra.plugin', 'Contents', 'MacOS', 'Extra'), machO64LE(8));

    // Nested binaries inside frameworks and resources, plus a non-signable .o object (ignored).
    const dylib = join(app, 'Contents', 'Frameworks', 'Core.framework', 'Versions', 'A', 'Libraries', 'libfoo.dylib');
    const helperExec = join(app, 'Contents', 'Frameworks', 'Core.framework', 'Versions', 'A', 'Helpers', 'crashpad');
    const nodeAddon = join(app, 'Contents', 'Resources', 'server', 'node_modules', '@napi-rs', 'keyring', 'keyring.node');
    const strayObj = join(app, 'Contents', 'Resources', 'stray.o');
    writeFileSync(dylib, machO64LE(6));
    writeFileSync(helperExec, machO64LE(2));
    writeFileSync(nodeAddon, machO64LE(8));
    writeFileSync(strayObj, machO64LE(1));

    // Plain JS file (ignored) and a symlink (never followed).
    writeFileSync(join(app, 'Contents', 'Resources', 'server', 'server.mjs'), 'console.log(1);\n');
    try {
      symlinkSync('A', join(app, 'Contents', 'Frameworks', 'Core.framework', 'Versions', 'Current'));
    } catch {
      /* Windows without symlink privilege */
    }

    const targets = planMacSignTargets(app);
    const paths = targets.map((t) => t.path);
    const workerXpc = join(app, 'Contents', 'Frameworks', 'Sample Helper.app', 'Contents', 'XPCServices', 'Worker.xpc');
    const sampleHelper = join(app, 'Contents', 'Frameworks', 'Sample Helper.app');
    const extraPlugin = join(app, 'Contents', 'PlugIns', 'Extra.plugin');

    // Every nested binary and nested bundle comes before its enclosing bundle, and the outer app is last.
    expect(paths.indexOf(dylib)).toBeLessThan(paths.indexOf(join(app, 'Contents', 'Frameworks', 'Core.framework')));
    expect(paths.indexOf(helperExec)).toBeLessThan(paths.indexOf(join(app, 'Contents', 'Frameworks', 'Core.framework')));
    expect(paths.indexOf(workerXpc)).toBeLessThan(paths.indexOf(sampleHelper));
    expect(paths.indexOf(nodeAddon)).toBeLessThan(paths.indexOf(app));
    expect(paths.at(-1)).toBe(app);

    // Main binaries and non-signable objects are not signed on their own.
    expect(paths).not.toContain(join(app, 'Contents', 'MacOS', 'Sample'));
    expect(paths).not.toContain(join(app, 'Contents', 'Frameworks', 'Core.framework', 'Versions', 'A', 'Core'));
    expect(paths).not.toContain(join(app, 'Contents', 'Frameworks', 'Flat.framework', 'Flat'));
    expect(paths).not.toContain(join(sampleHelper, 'Contents', 'MacOS', 'Sample Helper'));
    expect(paths).not.toContain(join(workerXpc, 'Contents', 'MacOS', 'Worker'));
    expect(paths).not.toContain(join(extraPlugin, 'Contents', 'MacOS', 'Extra'));
    expect(paths).not.toContain(strayObj);

    // Entitlements: executables and .app/.xpc bundles get them; .dylib, .node, .framework and .plugin do not.
    const byPath = new Map(targets.map((t) => [t.path, t.entitlements]));
    expect(byPath.get(dylib)).toBe(false);
    expect(byPath.get(nodeAddon)).toBe(false);
    expect(byPath.get(join(app, 'Contents', 'Frameworks', 'Core.framework'))).toBe(false);
    expect(byPath.get(join(app, 'Contents', 'Frameworks', 'Flat.framework'))).toBe(false);
    expect(byPath.get(extraPlugin)).toBe(false);
    expect(byPath.get(helperExec)).toBe(true);
    expect(byPath.get(workerXpc)).toBe(true);
    expect(byPath.get(sampleHelper)).toBe(true);
    expect(byPath.get(app)).toBe(true);
  });

  const macIt = process.platform === 'darwin' ? it : it.skip;
  macIt(
    're-signs a real macOS DMG inside-out while keeping its layout and Applications symlink',
    () => {
      const src = join(dir, 'dmg-in');
      const app = join(src, 'Harness Relay.app');
      mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true });
      mkdirSync(join(app, 'Contents', 'Resources', 'helpers'), { recursive: true });

      // Real Mach-O binary from macOS so codesign --options runtime succeeds on it.
      copyFileSync('/usr/bin/true', join(app, 'Contents', 'MacOS', 'Harness Relay'));
      chmodSync(join(app, 'Contents', 'MacOS', 'Harness Relay'), 0o755);
      copyFileSync('/usr/bin/true', join(app, 'Contents', 'Resources', 'helpers', 'helper-bin'));
      chmodSync(join(app, 'Contents', 'Resources', 'helpers', 'helper-bin'), 0o755);
      writeFileSync(
        join(app, 'Contents', 'Info.plist'),
        '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>io.github.agentic-system-lab.harness-relay</string><key>CFBundleShortVersionString</key><string>2026.1220.0</string><key>CFBundleExecutable</key><string>Harness Relay</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>',
      );
      symlinkSync('/Applications', join(src, 'Applications'));

      const inputDmg = join(dir, 'input.dmg');
      const outputDmg = join(dir, 'output.dmg');
      execFileSync('/usr/bin/hdiutil', ['create', '-quiet', '-srcfolder', src, '-format', 'UDZO', '-volname', 'Harness Relay', inputDmg]);

      resignMacDmg({ inputDmg, outputDmg, entitlements: join(__dirname, '../desktop/entitlements.mac.plist') });
      expect(existsSync(outputDmg)).toBe(true);

      // Mount the output DMG and verify the Applications symlink and the re-signed app.
      const verifyMount = join(dir, 'verify-mnt');
      mkdirSync(verifyMount, { recursive: true });
      execFileSync('/usr/bin/hdiutil', ['attach', '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', verifyMount, outputDmg]);
      try {
        expect(lstatSync(join(verifyMount, 'Applications')).isSymbolicLink()).toBe(true);
        expect(readlinkSync(join(verifyMount, 'Applications'))).toBe('/Applications');
        execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', join(verifyMount, 'Harness Relay.app')]);
      } finally {
        execFileSync('/usr/bin/hdiutil', ['detach', '-force', verifyMount]);
      }
    },
    120_000,
  );
});

describe.skipIf(process.platform === 'win32')('the Release workflow signing and attest steps, run', () => {
  const runSigning = (env: Record<string, string>) => {
    const out = join(dir, `out-${Math.random().toString(36).slice(2)}`);
    writeFileSync(out, '');
    const r = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', releaseStep('Check macOS signing configuration')], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', GITHUB_OUTPUT: out, ...env },
    });
    const output = readFileSync(out, 'utf8');
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, output };
  };

  it('disables macOS signing when APPLE_TEAM_ID and all secrets are empty, and enables it when all are valid', () => {
    const off = runSigning({});
    expect(off.status).toBe(0);
    expect(off.output).toBe('enabled=false\n');

    const on = runSigning(VALID_ENV as Record<string, string>);
    expect(on.status).toBe(0);
    expect(on.output).toBe('enabled=true\n');
  });

  it('fails fast on partial secrets, missing secrets, or malformed IDs', () => {
    const partial = runSigning({ APPLE_CERT_P12: 'YQ==' });
    expect(partial.status).toBe(1);
    expect(partial.stdout).toContain('APPLE_TEAM_ID');

    const missing = runSigning({ APPLE_TEAM_ID: 'ABCDE12345', APPLE_CERT_P12: 'YQ==' });
    expect(missing.status).toBe(1);
    expect(missing.stdout).toContain('APPLE_CERT_PASSWORD');

    const badTeam = runSigning({ ...(VALID_ENV as Record<string, string>), APPLE_TEAM_ID: 'bad' });
    expect(badTeam.status).toBe(1);

    const badIssuer = runSigning({ ...(VALID_ENV as Record<string, string>), APPLE_API_ISSUER: 'nope' });
    expect(badIssuer.status).toBe(1);
  });

  it('verifies downloaded installers match the published release digests before attesting', () => {
    const work = mkdtempSync(join(dir, 'attest-'));
    const bin = join(work, 'bin');
    const temp = join(work, 'tmp');
    mkdirSync(join(work, 'installers'), { recursive: true });
    mkdirSync(bin, { recursive: true });
    mkdirSync(temp, { recursive: true });

    const files = {
      'Harness-Relay-2026-12-20-mac-arm64.dmg': 'mac-signed-bytes',
      'Harness-Relay-2026-12-20-linux-x86_64.AppImage': 'linux-bytes',
    };
    const publishedLines: string[] = [];
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(join(work, 'installers', name), content);
      const hash = createHash('sha256').update(content).digest('hex');
      publishedLines.push(`sha256:${hash}\t${name}`);
    }

    const publishedFile = join(work, 'gh-out.tsv');
    writeFileSync(publishedFile, `${publishedLines.join('\n')}\n`);
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\ncat "${publishedFile}"\n`, { mode: 0o755 });

    const script = releaseStep('Check that the installers match the published release');
    const env = {
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      RUNNER_TEMP: temp,
      GITHUB_REPOSITORY: 'Agentic-System-Lab/harness-relay',
      TAG: '2026-12-20',
      GH_TOKEN: 'dummy',
    };

    const ok = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', script], { cwd: work, encoding: 'utf8', env });
    expect(ok.status, ok.stderr + ok.stdout).toBe(0);
    expect(ok.stdout).toContain('Verified 2 published installers');

    // Tamper with one file -> must fail so an unmatching artifact is never attested.
    writeFileSync(join(work, 'installers', 'Harness-Relay-2026-12-20-mac-arm64.dmg'), 'mac-unsigned-bytes');
    const bad = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', script], { cwd: work, encoding: 'utf8', env });
    expect(bad.status).not.toBe(0);
    expect(bad.stdout).toContain('do not match the assets published on 2026-12-20');

    // Restore valid bytes, then verify fail-closed on null digest, missing asset, and extra local file.
    writeFileSync(join(work, 'installers', 'Harness-Relay-2026-12-20-mac-arm64.dmg'), 'mac-signed-bytes');

    writeFileSync(publishedFile, `null\tHarness-Relay-2026-12-20-mac-arm64.dmg\n${publishedLines[1]}\n`);
    expect(spawnSync('bash', ['-e', '-o', 'pipefail', '-c', script], { cwd: work, encoding: 'utf8', env }).status).not.toBe(0);

    writeFileSync(publishedFile, `${publishedLines[0]}\n`);
    expect(spawnSync('bash', ['-e', '-o', 'pipefail', '-c', script], { cwd: work, encoding: 'utf8', env }).status).not.toBe(0);

    writeFileSync(publishedFile, `${publishedLines.join('\n')}\n`);
    writeFileSync(join(work, 'installers', 'extra.bin'), 'unexpected');
    expect(spawnSync('bash', ['-e', '-o', 'pipefail', '-c', script], { cwd: work, encoding: 'utf8', env }).status).not.toBe(0);
  });
});
