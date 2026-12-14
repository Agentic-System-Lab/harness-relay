/**
 * Checks Cost-to-Outcome Benchmark's Bend 2 formal specifications and proofs
 * (`bend/LAWS.bend`, `bend/PROOF.bend`, `bend/*.bend`), and verifies that every
 * model module compiles cleanly to an ES module (`.mjs`).
 *
 * Usage:
 *   npm --prefix cost-to-outcome-benchmark run bend:check
 *   npx tsx cost-to-outcome-benchmark/scripts/bend-check.ts [--verdict]
 */
import { execFileSync } from 'node:child_process';
import { accessSync, constants, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const BEND_DIR = join(ROOT, 'bend');
const PROOF_ONLY_FILES = new Set(['LAWS.bend', 'PROOF.bend']);

function isExecutableFile(p: string, platform: NodeJS.Platform): boolean {
  try {
    if (!statSync(p).isFile()) return false;
    if (platform === 'win32') return p.toLowerCase().endsWith('.exe');
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findBendBinary(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | undefined {
  const explicit = env.BEND_BIN?.trim();
  if (explicit && isExecutableFile(explicit, platform)) return resolve(explicit);
  const name = platform === 'win32' ? 'bend.exe' : 'bend';
  const bendHome = env.BEND_HOME?.trim() || join(homedir(), '.bend');
  const pathEnv = env.PATH ?? env.Path ?? '';
  const dirs = [join(bendHome, 'bin'), ...pathEnv.split(platform === 'win32' ? ';' : ':')];
  for (const dir of dirs) {
    const trimmed = dir.trim().replace(/^"|"$/g, '');
    if (!trimmed) continue;
    const candidate = resolve(trimmed, name);
    if (isExecutableFile(candidate, platform)) return candidate;
  }
  return undefined;
}

export function checkBenchmarkBendProofs(bin: string, verdict = false): string {
  const args = [join(BEND_DIR, 'PROOF.bend'), ...(verdict ? ['--verdict'] : [])];
  return execFileSync(bin, args, {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, BEND_NO_TELEMETRY: '1' },
  });
}

export function compileBenchmarkBendModules(bin: string, outDir: string): string[] {
  const modules = readdirSync(BEND_DIR)
    .filter((f) => f.endsWith('.bend') && !PROOF_ONLY_FILES.has(f))
    .sort();
  const outputs: string[] = [];
  for (const mod of modules) {
    const out = join(outDir, mod.replace(/\.bend$/, '.mjs'));
    execFileSync(bin, [join(BEND_DIR, mod), '-o', out], {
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
  const out = checkBenchmarkBendProofs(bin, verdict);
  process.stdout.write(out);
  if (!out.includes('ALL PROOFS CHECK')) {
    console.error('Expected ALL PROOFS CHECK from bend bend/PROOF.bend');
    process.exit(1);
  }
  const dir = mkdtempSync(join(tmpdir(), 'c2o-bend-'));
  try {
    const compiled = compileBenchmarkBendModules(bin, dir);
    console.log(`Compiled ${compiled.length} Cost-to-Outcome Bend modules to ES modules cleanly.`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
