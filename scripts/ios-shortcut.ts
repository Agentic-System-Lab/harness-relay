#!/usr/bin/env tsx
/**
 * Generates (and on macOS optionally signs) the universal "Send to Harness Relay" Apple Shortcut.
 * The template contains no server URLs or secrets: pairing happens directly on the user's iPhone via
 * `shortcuts://run-shortcut` from Harness Relay Settings.
 *
 * Usage:
 *   npx tsx scripts/ios-shortcut.ts                      # writes unsigned plist to stdout
 *   npx tsx scripts/ios-shortcut.ts --out <file>         # writes unsigned plist to <file>
 *   npx tsx scripts/ios-shortcut.ts --sign               # macOS only: signs into src/web/public/shortcuts/send-to-harness-relay.shortcut
 *   npx tsx scripts/ios-shortcut.ts --sign --out <file>  # macOS only: signs into <file>
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { findOnPath } from '../src/server/executable';
import { BUNDLED_SHORTCUT_FILE, buildIosShortcutPlist } from '../src/server/iosShortcut';
import { runSync } from '../src/server/process';

const args = process.argv.slice(2);
const sign = args.includes('--sign');
const outIndex = args.indexOf('--out');
const outArg = outIndex >= 0 ? args[outIndex + 1] : undefined;

const plist = buildIosShortcutPlist();

if (!sign) {
  if (!outArg) {
    process.stdout.write(plist);
  } else {
    const dest = resolve(outArg);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, plist, 'utf8');
    console.log(`Wrote unsigned Apple Shortcut plist to ${dest}`);
  }
  process.exit(0);
}

if (process.platform !== 'darwin') {
  console.error('Error: --sign requires macOS (uses Apple `shortcuts sign --mode anyone`).');
  process.exit(1);
}

const bin = findOnPath('shortcuts', process.env, process.platform);
if (!bin) {
  console.error('Error: `shortcuts` command not found on PATH.');
  process.exit(1);
}

const dest = resolve(outArg ?? BUNDLED_SHORTCUT_FILE);
mkdirSync(dirname(dest), { recursive: true });
const workDir = mkdtempSync(join(tmpdir(), 'harness-relay-shortcut-'));
const tempInput = join(workDir, 'unsigned.shortcut');
try {
  writeFileSync(tempInput, plist, { encoding: 'utf8', mode: 0o600 });
  const plutil = findOnPath('plutil', process.env, process.platform);
  if (plutil) {
    runSync(plutil, ['-convert', 'binary1', tempInput], { timeoutMs: 10_000, env: process.env });
  }
  const res = runSync(bin, ['sign', '--mode', 'anyone', '--input', tempInput, '--output', dest], {
    timeoutMs: 30_000,
    env: process.env,
  });
  if (res.status !== 0 || !existsSync(dest)) {
    console.error(res.stderr || res.stdout || 'shortcuts sign failed');
    process.exit(1);
  }
  console.log(`Signed Apple Shortcut written to ${dest}`);
} finally {
  rmSync(workDir, { recursive: true, force: true });
}
