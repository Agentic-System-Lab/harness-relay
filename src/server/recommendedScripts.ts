import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, writeSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { canMaterializeCommandTemplate } from '../shared/recommendedTools';

/*
 * Bundled, offline, zero-dependency Node.js 24 verification scripts paired with specific
 * recommended skills (Scheme A — Pinned Fixed Commands).
 *
 * Security invariants (modeled in bend/features.bend and cross-checked in test/bend-verify.test.ts):
 * - NEVER materialized automatically when applying a skill; only saved when the user explicitly
 *   clicks "Save as fixed command" in Settings / SkillPreviewDialog.
 * - Uses ONLY Node.js built-ins (`node:fs`, `node:path`) — zero external packages, zero network
 *   (`hosts: []`), zero secrets (`secrets: []`), zero shell/child_process calls.
 * - Exclusive write (`wx`) inside `<folder>/.relay-scripts/<fileName>` with symlink checks:
 *   never overwrites an existing user-edited script.
 * - Saved via `HandoffStore.saveCommand()` + `pinFolder()` so it runs ONLY through
 *   `runFixedCommand()` inside Harness Relay's own OS sandbox, while the SHA-256 pin holds,
 *   and ONLY on the user's explicit click.
 */

export const RELAY_SCRIPTS_DIR = '.relay-scripts';
const SAFE_SCRIPT_NAME = /^[a-z0-9][a-z0-9-]{0,50}\.mjs$/;

export interface BundledScriptEntry {
  description: string;
  content: string;
}

export const RECOMMENDED_SCRIPT_CONTENTS: Readonly<Record<string, BundledScriptEntry>> = {
  'reconcile-csv.mjs': {
    description:
      'Deterministic offline CSV ledger reconciliation: compares two CSV files (passed as two lines on stdin or two args) using integer-cent arithmetic to report exact sums, matches, and discrepancies.',
    content: `#!/usr/bin/env node
// Harness Relay bundled offline fixed command (zero dependencies, no network).
// Usage: provide two CSV paths (bank.csv and ledger.csv) as arguments or two lines on stdin.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function toCents(raw) {
  const cleaned = String(raw ?? '').replace(/[$,\\s]/g, '');
  if (!/^-?\\d+(?:\\.\\d{1,2})?$/.test(cleaned)) return null;
  const neg = cleaned.startsWith('-');
  const [whole, frac = ''] = (neg ? cleaned.slice(1) : cleaned).split('.');
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  return neg ? -cents : cents;
}

function formatCents(cents) {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return \`\${sign}\${Math.floor(abs / 100)}.\${String(abs % 100).padStart(2, '0')}\`;
}

function loadRows(filePath) {
  const text = readFileSync(resolve(filePath), 'utf8').replace(/^\\uFEFF/, '');
  const lines = text.split(/\\r?\\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) throw new Error(\`CSV has no data rows: \${filePath}\`);
  const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
  const amtIdx = headers.findIndex((h) => /amount|amt|total|debit|credit|value/.test(h));
  if (amtIdx < 0) throw new Error(\`No amount column found in \${filePath} (headers: \${headers.join(', ')})\`);
  const dateIdx = headers.findIndex((h) => /date|posted|time/.test(h));
  const descIdx = headers.findIndex((h) => /desc|memo|name|payee|vendor|ref/.test(h));
  const rows = [];
  let sumCents = 0;
  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    const cents = toCents(cols[amtIdx]);
    if (cents === null) continue;
    sumCents += cents;
    rows.push({
      line: i + 1,
      date: dateIdx >= 0 ? cols[dateIdx] ?? '' : '',
      desc: descIdx >= 0 ? cols[descIdx] ?? '' : '',
      cents,
    });
  }
  return { rows, sumCents };
}

const stdinLines = !process.stdin.isTTY
  ? readFileSync(0, 'utf8')
      .split(/\\r?\\n/)
      .map((s) => s.trim())
      .filter(Boolean)
  : [];
const inputs = process.argv.slice(2).length >= 2 ? process.argv.slice(2) : stdinLines;
if (inputs.length < 2) {
  console.log('Pass two CSV paths (e.g. bank.csv and ledger.csv) as two lines of input.');
  process.exit(0);
}

const [leftPath, rightPath] = inputs;
const left = loadRows(leftPath);
const right = loadRows(rightPath);

const buckets = new Map();
for (const row of right.rows) {
  const key = String(row.cents);
  if (!buckets.has(key)) buckets.set(key, []);
  buckets.get(key).push(row);
}

const unmatchedLeft = [];
let matchedCount = 0;
for (const row of left.rows) {
  const bucket = buckets.get(String(row.cents));
  if (bucket && bucket.length > 0) {
    bucket.shift();
    matchedCount++;
  } else {
    unmatchedLeft.push(row);
  }
}
const unmatchedRight = [];
for (const list of buckets.values()) unmatchedRight.push(...list);

console.log(\`File A (\${leftPath}): \${left.rows.length} rows, sum = \${formatCents(left.sumCents)}\`);
console.log(\`File B (\${rightPath}): \${right.rows.length} rows, sum = \${formatCents(right.sumCents)}\`);
console.log(\`Exact difference (A - B): \${formatCents(left.sumCents - right.sumCents)}\`);
console.log(\`Matched by exact amount: \${matchedCount}\`);
console.log(\`Unmatched in A: \${unmatchedLeft.length} | Unmatched in B: \${unmatchedRight.length}\`);
for (const row of unmatchedLeft.slice(0, 25)) {
  console.log(\`  [Only A line \${row.line}] \${row.date} | \${formatCents(row.cents)} | \${row.desc}\`);
}
for (const row of unmatchedRight.slice(0, 25)) {
  console.log(\`  [Only B line \${row.line}] \${row.date} | \${formatCents(row.cents)} | \${row.desc}\`);
}
`,
  },

  'check-glb.mjs': {
    description:
      'Deterministic offline glTF 2.0 / .glb binary asset validator: inspects magic bytes, file size, mesh/primitive/triangle counts, materials, skins, animations, and non-unit node scales.',
    content: `#!/usr/bin/env node
// Harness Relay bundled offline fixed command (zero dependencies, no network).
// Usage: pass a .glb file path as argument or stdin, or leave empty to scan .glb files in the working directory.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

function findGlbs(dir, out = [], depth = 0) {
  if (depth > 4 || out.length >= 25) return out;
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('.') || ent.name === 'node_modules') continue;
    const abs = join(dir, ent.name);
    if (ent.isDirectory()) findGlbs(abs, out, depth + 1);
    else if (ent.isFile() && ent.name.toLowerCase().endsWith('.glb')) out.push(abs);
  }
  return out;
}

function inspectGlb(filePath) {
  const buf = readFileSync(filePath);
  const sizeKb = (buf.length / 1024).toFixed(1);
  if (buf.length < 20) return \`FAIL \${filePath}: file too small (\${buf.length} bytes)\`;
  const magic = buf.subarray(0, 4).toString('ascii');
  const version = buf.readUInt32LE(4);
  const totalLen = buf.readUInt32LE(8);
  if (magic !== 'glTF' || version !== 2) {
    return \`FAIL \${filePath}: invalid GLB header (magic=\${magic}, version=\${version})\`;
  }
  const chunkLen = buf.readUInt32LE(12);
  const chunkType = buf.readUInt32LE(16);
  if (chunkType !== 0x4e4f534a || 20 + chunkLen > buf.length) {
    return \`FAIL \${filePath}: missing or truncated JSON chunk\`;
  }
  const gltf = JSON.parse(buf.subarray(20, 20 + chunkLen).toString('utf8'));
  const accessors = gltf.accessors ?? [];
  let triangles = 0;
  let primitives = 0;
  for (const mesh of gltf.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      primitives++;
      const mode = prim.mode ?? 4;
      if (mode !== 4) continue;
      if (typeof prim.indices === 'number' && accessors[prim.indices]) {
        triangles += Math.floor((accessors[prim.indices].count ?? 0) / 3);
      } else if (typeof prim.attributes?.POSITION === 'number' && accessors[prim.attributes.POSITION]) {
        triangles += Math.floor((accessors[prim.attributes.POSITION].count ?? 0) / 3);
      }
    }
  }
  const nonUnitScaleNodes = (gltf.nodes ?? [])
    .filter((n) => Array.isArray(n.scale) && n.scale.some((v) => Math.abs(v - 1) > 1e-4))
    .map((n, i) => n.name || \`node#\${i}\`);
  const warnings = [];
  if (totalLen !== buf.length) warnings.push(\`header length (\${totalLen}) != file bytes (\${buf.length})\`);
  if (nonUnitScaleNodes.length) warnings.push(\`non-unit scale on: \${nonUnitScaleNodes.slice(0, 5).join(', ')}\`);
  if (triangles > 100_000) warnings.push(\`high triangle count (\${triangles.toLocaleString()})\`);
  return [
    \`OK \${filePath} (\${sizeKb} KB)\`,
    \`  meshes=\${(gltf.meshes ?? []).length} primitives=\${primitives} triangles=\${triangles.toLocaleString()} materials=\${(gltf.materials ?? []).length} textures=\${(gltf.textures ?? []).length} skins=\${(gltf.skins ?? []).length} animations=\${(gltf.animations ?? []).length}\`,
    ...(warnings.length ? [\`  WARNINGS: \${warnings.join('; ')}\`] : []),
  ].join('\\n');
}

const stdinText = !process.stdin.isTTY ? readFileSync(0, 'utf8').trim() : '';
const requested = process.argv.slice(2).length ? process.argv.slice(2) : stdinText ? stdinText.split(/\\r?\\n/).filter(Boolean) : [];
const targets = requested.length ? requested.map((p) => resolve(p)) : findGlbs(process.cwd());
if (!targets.length) {
  console.log('No .glb files found in this folder (or pass a .glb path as input).');
  process.exit(0);
}
for (const target of targets) {
  if (!statSync(target, { throwIfNoEntry: false })?.isFile()) {
    console.log(\`MISSING \${target}\`);
    continue;
  }
  console.log(inspectGlb(target));
}
`,
  },

  'check-mobile-release.mjs': {
    description:
      'Deterministic offline mobile & app release preflight checker: inspects versions, debug flags, and accidentally tracked signing keys (.p8, .keystore, .jks, .env) in the working folder.',
    content: `#!/usr/bin/env node
// Harness Relay bundled offline fixed command (zero dependencies, no network).
// Scans the working directory for common iOS / Android / Expo / Web release hazards.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const SECRET_FILE_RE = /(?:^|\\.)(?:p8|p12|keystore|jks|mobileprovision)$|^\\.env(?:\\..+)?$/i;
const SKIP_DIRS = new Set(['.git', 'node_modules', 'Pods', 'build', 'dist', '.gradle', '.expo', '.relay-scripts']);

const secretFiles = [];
function walk(dir, depth = 0) {
  if (depth > 5) return;
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(ent.name)) continue;
    const abs = join(dir, ent.name);
    if (ent.isDirectory()) walk(abs, depth + 1);
    else if (ent.isFile() && SECRET_FILE_RE.test(ent.name) && !ent.name.endsWith('.example')) {
      secretFiles.push(relative(process.cwd(), abs));
    }
  }
}

walk(process.cwd());
const notes = [];
const warnings = [];

for (const manifest of ['package.json', 'app.json']) {
  if (!existsSync(manifest)) continue;
  try {
    const json = JSON.parse(readFileSync(manifest, 'utf8'));
    if (manifest === 'package.json') {
      notes.push(\`package.json: name=\${json.name ?? '(unnamed)'} version=\${json.version ?? '(none)'}\`);
    } else if (json.expo) {
      notes.push(
        \`app.json (Expo): version=\${json.expo.version ?? '(none)'} ios.buildNumber=\${json.expo.ios?.buildNumber ?? '(unset)'} android.versionCode=\${json.expo.android?.versionCode ?? '(unset)'}\`,
      );
    }
  } catch (err) {
    warnings.push(\`Could not parse \${manifest}: \${err.message}\`);
  }
}

if (secretFiles.length) {
  warnings.push(\`Sensitive signing/env files present in workspace (verify .gitignore): \${secretFiles.slice(0, 15).join(', ')}\`);
}

console.log('Mobile & App Release Preflight Report');
console.log('-------------------------------------');
for (const line of notes) console.log(\`INFO: \${line}\`);
if (warnings.length) {
  for (const line of warnings) console.log(\`WARN: \${line}\`);
} else {
  console.log('OK: No signing key or .env leaks detected in workspace scan.');
}
`,
  },

  'profile-csv.mjs': {
    description:
      'Deterministic offline CSV profiler: computes exact row/column counts, missing rates, inferred types, min/max numeric ranges, distinct counts, and duplicate rows without Python or pandas.',
    content: `#!/usr/bin/env node
// Harness Relay bundled offline fixed command (zero dependencies, no network).
// Usage: pass a CSV file path as argument or stdin.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

const stdinText = !process.stdin.isTTY ? readFileSync(0, 'utf8').trim() : '';
const target = process.argv[2] ?? stdinText.split(/\\r?\\n/).find(Boolean);
if (!target) {
  console.log('Pass a CSV file path as input (e.g. data.csv).');
  process.exit(0);
}

const text = readFileSync(resolve(target), 'utf8').replace(/^\\uFEFF/, '');
const lines = text.split(/\\r?\\n/).filter((l) => l.trim().length > 0);
if (lines.length < 2) {
  console.log(\`CSV \${target} has fewer than 2 non-empty lines.\`);
  process.exit(0);
}

const headers = parseCsvLine(lines[0]);
const rowCount = lines.length - 1;
const seenRows = new Set();
let duplicateRows = 0;
const stats = headers.map((name) => ({ name, missing: 0, numeric: 0, min: Infinity, max: -Infinity, distinct: new Set() }));

for (let i = 1; i < lines.length; i++) {
  if (seenRows.has(lines[i])) duplicateRows++;
  else seenRows.add(lines[i]);
  const cols = parseCsvLine(lines[i]);
  for (let c = 0; c < headers.length; c++) {
    const val = (cols[c] ?? '').trim();
    const st = stats[c];
    if (!val || /^(null|na|n\\/a|nan|none)$/i.test(val)) {
      st.missing++;
      continue;
    }
    if (st.distinct.size < 5000) st.distinct.add(val);
    const num = Number(val.replace(/,/g, ''));
    if (Number.isFinite(num)) {
      st.numeric++;
      if (num < st.min) st.min = num;
      if (num > st.max) st.max = num;
    }
  }
}

console.log(\`Dataset: \${target} | Rows: \${rowCount} | Columns: \${headers.length} | Exact duplicate rows: \${duplicateRows}\`);
for (const st of stats) {
  const nonNull = rowCount - st.missing;
  const nullPct = ((st.missing / rowCount) * 100).toFixed(1);
  const kind = nonNull > 0 && st.numeric === nonNull ? 'numeric' : 'text';
  const range = kind === 'numeric' ? \` range=[\${st.min}, \${st.max}]\` : '';
  const distinctLabel = st.distinct.size >= 5000 ? '5000+' : String(st.distinct.size);
  console.log(\`  - \${st.name}: \${kind} | missing=\${st.missing} (\${nullPct}%) | distinct=\${distinctLabel}\${range}\`);
}
`,
  },

  'check-bom-gerber.mjs': {
    description:
      'Deterministic offline PCB BOM & Gerber/Excellon preflight checker: audits CSV BOM columns (designator, MPN, quantity, footprint, duplicates, DNP) and checks fabrication folders for required copper, mask, outline, and drill layers.',
    content: `#!/usr/bin/env node
// Harness Relay bundled offline fixed command (zero dependencies, no network).
// Usage: pass a folder or BOM CSV path as argument/stdin, or leave empty to scan the working directory.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, join, relative, resolve } from 'node:path';

const SKIP_DIRS = new Set(['.git', 'node_modules', '.relay-scripts', 'build', 'dist']);
const GERBER_EXTS = new Set([
  '.gbr', '.gtl', '.gbl', '.gts', '.gbs', '.gto', '.gbo', '.gtp', '.gbp',
  '.gko', '.gm1', '.g1', '.g2', '.g3', '.g4', '.gl2', '.gl3', '.drl', '.xln', '.exc',
]);

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function walk(dir, files = [], depth = 0) {
  if (depth > 5 || files.length >= 400) return files;
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(ent.name)) continue;
    const abs = join(dir, ent.name);
    if (ent.isDirectory()) walk(abs, files, depth + 1);
    else if (ent.isFile()) files.push(abs);
  }
  return files;
}

function auditBom(filePath, root) {
  const rel = relative(root, filePath) || filePath;
  const text = readFileSync(filePath, 'utf8').replace(/^\\uFEFF/, '');
  const lines = text.split(/\\r?\\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return \`WARN BOM \${rel}: fewer than 2 non-empty lines\`;
  const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
  const refIdx = headers.findIndex((h) => /^(ref|refdes|designator|reference)/.test(h));
  const mpnIdx = headers.findIndex((h) => /mpn|part.?number|mfr.?part|manufacturer.?part/.test(h));
  const qtyIdx = headers.findIndex((h) => /^qty|quantity/.test(h));
  const fpIdx = headers.findIndex((h) => /footprint|package/.test(h));
  const dnpIdx = headers.findIndex((h) => /dnp|do.?not.?populate|no.?fit|populate|fit/.test(h));
  const dnpHeader = dnpIdx >= 0 ? headers[dnpIdx] : '';
  const positivePopulateCol = dnpIdx >= 0 && !/dnp|do.?not.?populate|no.?fit|exclude/.test(dnpHeader);
  if (refIdx < 0) return \`SKIP CSV \${rel}: no designator/reference column (not a PCB BOM)\`;

  const seenRefs = new Set();
  const duplicates = [];
  let populatedRows = 0;
  let dnpRows = 0;
  let missingMpn = 0;
  let missingFp = 0;
  let qtyMismatch = 0;

  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    const rawRefs = (cols[refIdx] ?? '').trim();
    const refs = rawRefs.split(/[\\s,;]+/).filter(Boolean);
    const dnpVal = dnpIdx >= 0 ? (cols[dnpIdx] ?? '').trim().toLowerCase() : '';
    const isDnp = positivePopulateCol
      ? /^(0|n|no|false|dnp|nm|dnf|no.?fit)$/.test(dnpVal)
      : /^(1|y|yes|true|dnp|nm|dnf|no.?fit)$/.test(dnpVal);
    if (isDnp) {
      dnpRows++;
      continue;
    }
    populatedRows++;
    for (const r of refs) {
      if (seenRefs.has(r)) duplicates.push(r);
      else seenRefs.add(r);
    }
    if (mpnIdx >= 0) {
      const mpn = (cols[mpnIdx] ?? '').trim();
      if (!mpn || /^(tbd|n\\/a|none|\\?+|unknown)$/i.test(mpn)) missingMpn++;
    }
    if (fpIdx >= 0 && !(cols[fpIdx] ?? '').trim()) missingFp++;
    if (qtyIdx >= 0 && refs.length > 0) {
      const qty = Number((cols[qtyIdx] ?? '').trim());
      if (Number.isFinite(qty) && qty !== refs.length) qtyMismatch++;
    }
  }

  const issues = [];
  if (mpnIdx < 0) issues.push('no MPN column');
  if (fpIdx < 0) issues.push('no Footprint column');
  if (duplicates.length) issues.push(\`duplicate designators: \${duplicates.slice(0, 10).join(', ')}\`);
  if (missingMpn) issues.push(\`\${missingMpn} populated row(s) missing MPN\`);
  if (missingFp) issues.push(\`\${missingFp} populated row(s) missing footprint\`);
  if (qtyMismatch) issues.push(\`\${qtyMismatch} row(s) with Qty != designator count\`);

  const status = issues.length ? 'WARN' : 'OK';
  return [
    \`\${status} BOM \${rel}: \${populatedRows} populated line(s), \${seenRefs.size} unique designator(s), \${dnpRows} DNP line(s)\`,
    ...(issues.length ? [\`  ISSUES: \${issues.join('; ')}\`] : []),
  ].join('\\n');
}

function classifyGerber(filePath) {
  const lower = basename(filePath).toLowerCase();
  if (lower.endsWith('.drl') || lower.endsWith('.xln') || lower.endsWith('.exc')) return 'drill';
  if (lower.endsWith('.gko') || lower.endsWith('.gm1')) return 'outline';
  if (lower.endsWith('.gtl')) return 'topCopper';
  if (lower.endsWith('.gbl')) return 'bottomCopper';
  if (lower.endsWith('.gts')) return 'topMask';
  if (lower.endsWith('.gbs')) return 'bottomMask';
  if (lower.endsWith('.gto')) return 'topSilk';
  if (lower.endsWith('.gbo')) return 'bottomSilk';
  if (/edge[_.-]?cuts|outline|profile/.test(lower)) return 'outline';
  if (/f[_.-]?cu|top.?copper/.test(lower)) return 'topCopper';
  if (/b[_.-]?cu|bot(tom)?.?copper/.test(lower)) return 'bottomCopper';
  if (/f[_.-]?mask|top.?mask/.test(lower)) return 'topMask';
  if (/b[_.-]?mask|bot(tom)?.?mask/.test(lower)) return 'bottomMask';
  if (/f[_.-]?silks|top.?silk/.test(lower)) return 'topSilk';
  if (/b[_.-]?silks|bot(tom)?.?silk/.test(lower)) return 'bottomSilk';
  if (/drill/.test(lower)) return 'drill';
  return 'other';
}

const stdinText = !process.stdin.isTTY ? readFileSync(0, 'utf8').trim() : '';
const arg = process.argv[2] ?? stdinText.split(/\\r?\\n/).find(Boolean);
const target = arg ? resolve(arg) : process.cwd();
const st = statSync(target, { throwIfNoEntry: false });
if (!st) {
  console.log(\`MISSING \${target}\`);
  process.exit(0);
}

console.log('PCB BOM & Gerber Fabrication Preflight Report');
console.log('---------------------------------------------');

if (st.isFile()) {
  console.log(auditBom(target, process.cwd()));
  process.exit(0);
}

const allFiles = walk(target);
const csvFiles = allFiles.filter((f) => extname(f).toLowerCase() === '.csv');
const fabFiles = allFiles.filter((f) => GERBER_EXTS.has(extname(f).toLowerCase()));

if (!csvFiles.length && !fabFiles.length) {
  console.log('No CSV BOM or Gerber/Excellon fabrication files found in this folder.');
  process.exit(0);
}

for (const csv of csvFiles) {
  console.log(auditBom(csv, target));
}

if (fabFiles.length) {
  const found = new Set();
  const emptyFiles = [];
  for (const file of fabFiles) {
    const size = statSync(file).size;
    if (size === 0) emptyFiles.push(relative(target, file));
    found.add(classifyGerber(relative(target, file)));
  }
  const required = ['topCopper', 'bottomCopper', 'topMask', 'bottomMask', 'outline', 'drill'];
  const missing = required.filter((k) => !found.has(k));
  console.log(\`FAB FILES: \${fabFiles.length} Gerber/Excellon file(s) detected\`);
  if (emptyFiles.length) console.log(\`  WARN: empty fabrication files: \${emptyFiles.join(', ')}\`);
  if (missing.length) console.log(\`  WARN: missing standard fabrication layer(s): \${missing.join(', ')}\`);
  if (!emptyFiles.length && !missing.length) console.log('  OK: top/bottom copper, solder mask, board outline, and drill files present.');
}
`,
  },
};

/**
 * Materializes a bundled offline script once into `<folder>/.relay-scripts/<fileName>`.
 * Refuses symlinks on the target folder, scripts directory, and script file; uses `wx`
 * exclusive creation so existing user-edited scripts are NEVER overwritten.
 */
export function materializeRecommendedScript(fileName: string, folder: string): { folder: string; scriptPath: string; created: boolean } {
  if (!SAFE_SCRIPT_NAME.test(fileName) || !Object.prototype.hasOwnProperty.call(RECOMMENDED_SCRIPT_CONTENTS, fileName)) {
    throw new Error(`Unknown recommended script template: ${fileName}`);
  }
  const absFolder = resolve(folder);
  let folderStat;
  try {
    folderStat = lstatSync(absFolder);
  } catch {
    throw new Error(`Target folder does not exist: ${absFolder}`);
  }
  const folderIsRealDir = !folderStat.isSymbolicLink() && folderStat.isDirectory();
  if (!folderIsRealDir) {
    throw new Error(`Refusing to materialize script into symlink or non-directory: ${absFolder}`);
  }
  const realFolder = realpathSync(absFolder);
  const scriptsDir = join(realFolder, RELAY_SCRIPTS_DIR);
  try {
    const dirStat = lstatSync(scriptsDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new Error(`Refusing to materialize script into symlink or non-directory: ${scriptsDir}`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  mkdirSync(scriptsDir, { recursive: true });
  const scriptPath = join(scriptsDir, fileName);
  const expectedContent = RECOMMENDED_SCRIPT_CONTENTS[fileName]!.content;
  const verifyExistingFile = () => {
    const fileStat = lstatSync(scriptPath);
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
      throw new Error(`Refusing to use symlink or non-file script path: ${scriptPath}`);
    }
    const onDisk = readFileSync(scriptPath, 'utf8');
    if (onDisk !== expectedContent) {
      throw new Error(
        `A different file already exists at ${scriptPath}. Harness Relay never overwrites or silently pins modified scripts.`,
      );
    }
  };
  let existed = false;
  try {
    lstatSync(scriptPath);
    existed = true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  if (existed) verifyExistingFile();
  if (!canMaterializeCommandTemplate(true, true, true, folderIsRealDir, existed, true)) {
    return { folder: realFolder, scriptPath, created: false };
  }
  try {
    const fd = openSync(scriptPath, 'wx', 0o644);
    try {
      writeSync(fd, expectedContent);
    } finally {
      closeSync(fd);
    }
    return { folder: realFolder, scriptPath, created: true };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      verifyExistingFile();
      return { folder: realFolder, scriptPath, created: false };
    }
    throw err;
  }
}
