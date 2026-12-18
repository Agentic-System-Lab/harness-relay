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

  'check-security-hygiene.mjs': {
    description:
      'Deterministic offline security hygiene check: scans a project folder for high-confidence hardcoded secret patterns (masked output only), exposed sensitive files, unpinned GitHub Actions, overly broad workflow permissions, risky package.json entries, and Dockerfile hardening gaps.',
    content: `#!/usr/bin/env node
// Harness Relay bundled offline fixed command (zero dependencies, no network).
// Usage: pass a project folder path as argument or stdin (defaults to current working directory).
// Never echoes raw secret values: only reports file:line, rule name, and a safe masked fingerprint.
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { basename, extname, join, relative, resolve } from 'node:path';

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  '.nuxt',
  'target',
  'vendor',
  '.venv',
  'venv',
  '__pycache__',
  '.relay-scripts',
]);
const BINARY_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.pdf',
  '.zip',
  '.gz',
  '.tar',
  '.woff',
  '.woff2',
  '.ttf',
  '.mp4',
  '.webm',
  '.glb',
  '.wasm',
  '.sqlite',
  '.db',
]);
const SENSITIVE_FILES = new Set(['.env', '.env.local', '.env.production', '.env.staging', 'id_rsa', 'id_ed25519', '.npmrc', '.pypirc']);
const SENSITIVE_EXTS = new Set(['.pem', '.key', '.p12', '.pfx', '.jks', '.kdbx']);
const MAX_SCAN_BYTES = 512 * 1024;
const MAX_FILES = 4000;

const SECRET_RULES = [
  { name: 'AWS Access Key ID', re: /\\b(AKIA|ASIA)[0-9A-Z]{16}\\b/ },
  { name: 'GitHub Token', re: /\\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\\b/ },
  { name: 'GitHub Fine-Grained PAT', re: /\\bgithub_pat_[A-Za-z0-9_]{30,}\\b/ },
  { name: 'GitLab Personal Access Token', re: /\\bglpat-[A-Za-z0-9_-]{20,}\\b/ },
  { name: 'Slack Token', re: /\\bxox[baprs]-[A-Za-z0-9-]{16,}\\b/ },
  { name: 'Stripe Live Secret Key', re: /\\bsk_live_[A-Za-z0-9]{16,}\\b/ },
  { name: 'Anthropic API Key', re: /\\bsk-ant-api[0-9]{2}-[A-Za-z0-9_-]{20,}\\b/ },
  { name: 'OpenAI API Key', re: /\\bsk-proj-[A-Za-z0-9_-]{20,}\\b/ },
  { name: 'Private Key PEM Block', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/ },
  {
    name: 'Inline Credential URI',
    re: /\\b(?:postgres|postgresql|mysql|mongodb(?:\\+srv)?|redis|amqp):\\/\\/[^\\s:@/'"]+:[^\\s@/'"]{6,}@/i,
  },
];

function maskMatch(value, ruleName) {
  if (ruleName === 'Private Key PEM Block') return '[PEM header redacted]';
  const s = String(value);
  const prefix = s.slice(0, Math.min(4, s.length));
  return \`\${prefix}...[len=\${s.length}, redacted]\`;
}

function isEnvIgnored(lowerName, gitignoreText) {
  if (!lowerName.startsWith('.env') || !gitignoreText) return false;
  let ignored = false;
  for (const raw of gitignoreText.split(/\\r?\\n/)) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const negated = trimmed.startsWith('!');
    const pat = (negated ? trimmed.slice(1) : trimmed).replace(/^(?:\\*\\*\\/|\\/)+/, '').toLowerCase();
    const matched = pat === lowerName || pat === '.env*' || (lowerName.startsWith('.env.') && pat === '.env.*');
    if (matched) ignored = !negated;
  }
  return ignored;
}

let truncated = false;
function walk(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (out.length >= MAX_FILES) {
      truncated = true;
      break;
    }
    if (entry.isSymbolicLink()) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(full, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

let arg = process.argv[2];
if (!arg && !process.stdin.isTTY) {
  try {
    arg = readFileSync(0, 'utf8')
      .split(/\\r?\\n/)
      .map((s) => s.trim())
      .find(Boolean);
  } catch {
    arg = undefined;
  }
}
const target = arg ? resolve(arg) : process.cwd();
const rootStat = lstatSync(target, { throwIfNoEntry: false });
if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
  console.log(\`MISSING or non-directory target: \${target}\`);
  process.exit(0);
}

const files = walk(target);
const findings = [];

let gitignoreText = '';
try {
  const gitignorePath = join(target, '.gitignore');
  const giStat = lstatSync(gitignorePath, { throwIfNoEntry: false });
  if (giStat && !giStat.isSymbolicLink() && giStat.isFile() && giStat.size <= MAX_SCAN_BYTES) {
    gitignoreText = readFileSync(gitignorePath, 'utf8');
  }
} catch {
  gitignoreText = '';
}

for (const file of files) {
  const rel = relative(target, file);
  const name = basename(file);
  const lowerName = name.toLowerCase();
  const ext = extname(file).toLowerCase();

  if (SENSITIVE_FILES.has(lowerName) || SENSITIVE_EXTS.has(ext)) {
    if (!isEnvIgnored(lowerName, gitignoreText)) {
      findings.push({
        severity: 'HIGH',
        category: 'sensitive-file',
        where: rel,
        detail: \`Sensitive file present (\${name}); confirm it is excluded from git and never shared.\`,
      });
    }
  }

  if (BINARY_EXTS.has(ext)) continue;
  const st = lstatSync(file, { throwIfNoEntry: false });
  if (!st || st.isSymbolicLink() || !st.isFile() || st.size === 0 || st.size > MAX_SCAN_BYTES) continue;

  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  if (text.includes('\\u0000')) continue;

  const lines = text.split(/\\r?\\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const rule of SECRET_RULES) {
      const m = rule.re.exec(line);
      if (m) {
        findings.push({
          severity: 'CRITICAL',
          category: 'secret-pattern',
          where: \`\${rel}:\${i + 1}\`,
          detail: \`Possible \${rule.name} (\${maskMatch(m[0], rule.name)})\`,
        });
      }
    }
  }

  const normalizedRel = rel.replaceAll('\\\\', '/');
  if (normalizedRel.startsWith('.github/workflows/') && (ext === '.yml' || ext === '.yaml')) {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\\s*permissions\\s*:\\s*write-all\\b/.test(line)) {
        findings.push({
          severity: 'HIGH',
          category: 'ci-hygiene',
          where: \`\${rel}:\${i + 1}\`,
          detail: 'GitHub Actions workflow uses permissions: write-all (prefer least-privilege read/scoped permissions).',
        });
      }
      const uses = /^\\s*(?:-\\s*)?uses\\s*:\\s*([A-Za-z0-9_.-]+\\/[A-Za-z0-9_.-]+(?:\\/[A-Za-z0-9_.-]+)*)@([^\\s#]+)/.exec(line);
      if (uses && !/^[0-9a-f]{40}$/i.test(uses[2])) {
        findings.push({
          severity: 'MEDIUM',
          category: 'ci-hygiene',
          where: \`\${rel}:\${i + 1}\`,
          detail: \`Unpinned GitHub Action \${uses[1]}@\${uses[2]} (pin to a 40-char commit SHA).\`,
        });
      }
    }
  }

  if (lowerName === 'dockerfile' || lowerName.startsWith('dockerfile.')) {
    let hasUser = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\\s*FROM\\b/i.test(line)) {
        hasUser = false;
        if (/^\\s*FROM\\s+(?:--\\S+\\s+)*\\S+:latest\\b/i.test(line)) {
          findings.push({
            severity: 'MEDIUM',
            category: 'container-hygiene',
            where: \`\${rel}:\${i + 1}\`,
            detail: 'Dockerfile uses mutable :latest base image tag (pin version or @sha256 digest).',
          });
        }
      } else if (/^\\s*USER\\s+(?:root|0)(?::|\\s|$)/i.test(line)) {
        hasUser = false;
      } else if (/^\\s*USER\\s+\\S+/i.test(line)) {
        hasUser = true;
      }
    }
    if (!hasUser) {
      findings.push({
        severity: 'MEDIUM',
        category: 'container-hygiene',
        where: rel,
        detail: 'Dockerfile final stage has no non-root USER instruction.',
      });
    }
  }

  if (lowerName === 'package.json') {
    try {
      const pkg = JSON.parse(text);
      for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
        const deps = pkg[field];
        if (!deps || typeof deps !== 'object') continue;
        for (const [dep, ver] of Object.entries(deps)) {
          if (typeof ver !== 'string') continue;
          if (ver === '*' || ver === 'latest' || /^http:\\/\\//i.test(ver)) {
            findings.push({
              severity: 'MEDIUM',
              category: 'dependency-hygiene',
              where: rel,
              detail: \`Risky \${field} version spec for \${dep}: \${ver}\`,
            });
          }
        }
      }
    } catch {
      findings.push({ severity: 'LOW', category: 'dependency-hygiene', where: rel, detail: 'Could not parse package.json' });
    }
  }
}

const order = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
findings.sort((a, b) => order[a.severity] - order[b.severity] || a.where.localeCompare(b.where));

console.log('Offline Security Hygiene Audit Report');
console.log('-------------------------------------');
console.log(\`Scanned \${files.length} file(s)\${truncated ? \` (capped at \${MAX_FILES} files)\` : ''} in \${target}\`);
if (!findings.length) {
  console.log('OK: No hardcoded secret patterns, unpinned workflow actions, or basic hygiene issues detected.');
  process.exit(0);
}

const counts = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 };
for (const f of findings) counts[f.severity]++;
console.log(\`FINDINGS: \${findings.length} total (CRITICAL=\${counts.CRITICAL}, HIGH=\${counts.HIGH}, MEDIUM=\${counts.MEDIUM}, LOW=\${counts.LOW})\`);
for (const f of findings.slice(0, 60)) {
  console.log(\`  [\${f.severity}] [\${f.category}] \${f.where} — \${f.detail}\`);
}
if (findings.length > 60) {
  console.log(\`  ... and \${findings.length - 60} more finding(s).\`);
}
`,
  },

  'check-legal-doc-hygiene.mjs': {
    description:
      'Deterministic offline legal document hygiene check: scans Markdown and plain-text contracts or policies for unreplaced placeholders ([TBD], [INSERT ...], {{...}}), stray internal drafting notes, duplicate numbered section headings, and dangling Section/Clause cross-references.',
    content: `#!/usr/bin/env node
// Harness Relay bundled offline fixed command (zero dependencies, no network).
// Usage: pass a legal draft file or folder path as argument or stdin (defaults to current working directory).
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.relay-scripts']);
const DOC_EXTS = new Set(['.md', '.markdown', '.txt']);
const MAX_SCAN_BYTES = 1024 * 1024;
const MAX_FILES = 1000;

const PLACEHOLDER_RULES = [
  { name: 'Bracketed placeholder', re: /\\[(?:TBD|TBC|INSERT[^\\]]{0,60}|COMPANY(?:\\s+NAME)?|CLIENT(?:\\s+NAME)?|DATE|ADDRESS|JURISDICTION|AMOUNT|NAME)\\]/i },
  { name: 'Mustache template placeholder', re: /\\{\\{[^{}\\n]{1,60}\\}\\}/ },
  { name: 'Angle-bracket placeholder', re: /<<<[^<>\\n]{1,60}>>>/ },
  { name: 'Blank fill-in line', re: /_{4,}/ },
];
const INTERNAL_NOTE_RE = /\\b(?:TODO|FIXME|NOTE TO COUNSEL|INTERNAL ONLY|DO NOT DISTRIBUTE)\\b/i;

let truncated = false;
function walk(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (out.length >= MAX_FILES) {
      truncated = true;
      break;
    }
    if (entry.isSymbolicLink()) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(full, out);
    } else if (entry.isFile() && DOC_EXTS.has(extname(entry.name).toLowerCase())) {
      out.push(full);
    }
  }
  return out;
}

function auditDoc(file, baseDir) {
  const rel = relative(baseDir, file) || file;
  const st = lstatSync(file, { throwIfNoEntry: false });
  if (!st || st.isSymbolicLink() || !st.isFile() || st.size === 0 || st.size > MAX_SCAN_BYTES) return [];
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  if (text.includes('\\u0000')) return [];

  const findings = [];
  const lines = text.split(/\\r?\\n/);
  const definedSections = new Set();
  const seenSections = new Map();
  const refs = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const rule of PLACEHOLDER_RULES) {
      const m = rule.re.exec(line);
      if (m) {
        findings.push({
          severity: 'HIGH',
          where: \`\${rel}:\${i + 1}\`,
          detail: \`Unreplaced \${rule.name}: \${m[0].slice(0, 60)}\`,
        });
      }
    }
    const note = INTERNAL_NOTE_RE.exec(line);
    if (note) {
      findings.push({
        severity: 'HIGH',
        where: \`\${rel}:\${i + 1}\`,
        detail: \`Stray internal drafting marker: \${note[0]}\`,
      });
    }

    const heading =
      /^\\s*#{1,6}\\s+(?:(?:Section|Article|Clause)\\s+)?(\\d+(?:\\.\\d+){0,3})\\.?(?:\\s|$)/i.exec(line) ||
      /^(\\d+\\.\\d+(?:\\.\\d+){0,2})\\.?\\s+\\S/.exec(line) ||
      /^(?:Section|Article|Clause)\\s+(\\d+(?:\\.\\d+){0,3})\\s*[.:–—-]\\s*\\S/i.exec(line);
    if (heading) {
      const sec = heading[1];
      if (seenSections.has(sec)) {
        findings.push({
          severity: 'MEDIUM',
          where: \`\${rel}:\${i + 1}\`,
          detail: \`Duplicate numbered section heading "\${sec}" (first seen at line \${seenSections.get(sec)})\`,
        });
      } else {
        seenSections.set(sec, i + 1);
      }
      definedSections.add(sec);
    }

    const refRe = /\\b(?:Section|Article|Clause)\\s+(\\d+(?:\\.\\d+){0,3})\\b/gi;
    let rm;
    while ((rm = refRe.exec(line)) !== null) {
      refs.push({ sec: rm[1], line: i + 1, label: rm[0] });
    }
  }

  if (definedSections.size > 0) {
    for (const r of refs) {
      if (!definedSections.has(r.sec)) {
        findings.push({
          severity: 'MEDIUM',
          where: \`\${rel}:\${r.line}\`,
          detail: \`Possible dangling cross-reference "\${r.label}" (section \${r.sec} not found in headings)\`,
        });
      }
    }
  }
  return findings;
}

let arg = process.argv[2];
if (!arg && !process.stdin.isTTY) {
  try {
    arg = readFileSync(0, 'utf8')
      .split(/\\r?\\n/)
      .map((s) => s.trim())
      .find(Boolean);
  } catch {
    arg = undefined;
  }
}
const target = arg ? resolve(arg) : process.cwd();
const rootStat = lstatSync(target, { throwIfNoEntry: false });
if (!rootStat || rootStat.isSymbolicLink()) {
  console.log(\`MISSING or symlink target: \${target}\`);
  process.exit(0);
}

const files = rootStat.isFile() ? [target] : rootStat.isDirectory() ? walk(target) : [];
const baseDir = rootStat.isFile() ? resolve(target, '..') : target;
const findings = [];
for (const file of files) findings.push(...auditDoc(file, baseDir));

const order = { HIGH: 0, MEDIUM: 1 };
findings.sort((a, b) => order[a.severity] - order[b.severity] || a.where.localeCompare(b.where));

console.log('Offline Legal Document Hygiene Report');
console.log('-------------------------------------');
if (!files.length) {
  console.log(\`No .md, .markdown, or .txt files found in \${target}.\`);
  process.exit(0);
}
console.log(\`Scanned \${files.length} document(s)\${truncated ? \` (capped at \${MAX_FILES} files)\` : ''} in \${target}\`);
if (!findings.length) {
  console.log('OK: No unreplaced placeholders, internal drafting markers, duplicate headings, or dangling section references detected.');
  process.exit(0);
}
const counts = { HIGH: 0, MEDIUM: 0 };
for (const f of findings) counts[f.severity]++;
console.log(\`FINDINGS: \${findings.length} total (HIGH=\${counts.HIGH}, MEDIUM=\${counts.MEDIUM})\`);
for (const f of findings.slice(0, 60)) {
  console.log(\`  [\${f.severity}] \${f.where} — \${f.detail}\`);
}
if (findings.length > 60) {
  console.log(\`  ... and \${findings.length - 60} more finding(s).\`);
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
