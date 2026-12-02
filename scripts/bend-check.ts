/**
 * Checks Harness Relay's Bend 2 formal specifications and proofs (`LAWS.bend`, `PROOF.bend`, `bend/*.bend`),
 * and verifies that every `bend/*.bend` module compiles cleanly to an ES module (`.mjs`).
 *
 * Usage:
 *   npm run bend:check
 *   npx tsx scripts/bend-check.ts [--verdict]
 */
import { execFileSync } from 'node:child_process';
import { accessSync, constants, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

function isExecutableFile(p: string, platform: NodeJS.Platform): boolean {
  if (!existsSync(p)) return false;
  if (platform === 'win32') return true;
  try {
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findBendBinary(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | undefined {
  const explicit = env.BEND_BIN?.trim();
  if (explicit && isExecutableFile(explicit, platform)) return explicit;
  const names = platform === 'win32' ? ['bend.exe', 'bend.cmd', 'bend'] : ['bend'];
  const bendHome = env.BEND_HOME?.trim() || join(homedir(), '.bend');
  for (const name of names) {
    const candidate = join(bendHome, 'bin', name);
    if (isExecutableFile(candidate, platform)) return candidate;
  }
  const pathEnv = env.PATH ?? env.Path ?? '';
  const pathSep = platform === 'win32' ? ';' : delimiter;
  for (const dir of pathEnv.split(pathSep)) {
    const trimmed = dir.trim().replace(/^"|"$/g, '');
    if (!trimmed) continue;
    for (const name of names) {
      const candidate = join(trimmed, name);
      if (isExecutableFile(candidate, platform)) return candidate;
    }
  }
  return undefined;
}

export function checkBendProofs(bin: string, verdict = false): string {
  const args = [join(ROOT, 'PROOF.bend'), ...(verdict ? ['--verdict'] : [])];
  return execFileSync(bin, args, {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, BEND_NO_TELEMETRY: '1' },
  });
}

export function compileBendModules(bin: string, outDir: string): string[] {
  const bendDir = join(ROOT, 'bend');
  const modules = readdirSync(bendDir)
    .filter((f) => f.endsWith('.bend'))
    .sort();
  const outputs: string[] = [];
  for (const mod of modules) {
    const out = join(outDir, mod.replace(/\.bend$/, '.mjs'));
    execFileSync(bin, [join(bendDir, mod), '-o', out], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, BEND_NO_TELEMETRY: '1' },
    });
    outputs.push(out);
  }
  return outputs;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const bin = findBendBinary();
  if (!bin) {
    console.error('bend binary not found. Install Bend 2 with: curl -fsSL https://bend-lang.com/install.sh | sh');
    process.exit(1);
  }
  const verdict = process.argv.includes('--verdict');
  const out = checkBendProofs(bin, verdict);
  process.stdout.write(out);
  if (!out.includes('ALL PROOFS CHECK')) {
    console.error('Expected ALL PROOFS CHECK from bend PROOF.bend');
    process.exit(1);
  }
  const dir = mkdtempSync(join(tmpdir(), 'relay-bend-'));
  try {
    const compiled = compileBendModules(bin, dir);
    console.log(`Compiled ${compiled.length} Bend modules to ES modules cleanly.`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
