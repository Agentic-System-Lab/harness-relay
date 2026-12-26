import { closeSync, lstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { prepareCached } from './db';
import {
  DEFAULT_WORKSPACE_INDEX_MAX_CHARS,
  DEFAULT_WORKSPACE_INDEX_MAX_FILE_KB,
  DEFAULT_WORKSPACE_INDEX_MAX_FILES,
  DEFAULT_WORKSPACE_INDEX_MAX_ROWS,
  DEFAULT_WORKSPACE_INDEX_MIN_FILES,
} from '../shared/types';
import type { GatewayTool } from './gateway';
import { realPath } from './protect';

/**
 * Phase 1 (Metadata-Assisted Search): incremental in-memory SQLite workspace index exposed as a
 * read-only Harness Relay MCP gateway tool (`workspace_index`).
 *
 * Indexes workspace structure, code symbols (TS/JS, Python, Go, Rust), and document headings/metadata
 * without exposing raw file contents in full or mutating the workspace. Inspired by Agency's
 * Metadata-Assisted Search (arXiv:2611.12122), adapted natively to Harness Relay's Node.js + MCP
 * gateway architecture (zero external dependencies, cross-platform, zero prompt-cache invalidation).
 */

export const SKIP_DIRS = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  '.next',
  '.nuxt',
  '.cache',
  '.agy',
  '.claude',
  '__pycache__',
  '.venv',
  'venv',
  'target',
  'vendor',
  '.turbo',
  '.parcel-cache',
]);

const CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.go', '.rs']);
const DOC_EXTS = new Set(['.md', '.mdx', '.txt', '.rst', '.json', '.yaml', '.yml', '.toml', '.ini', '.csv', '.log']);

const MAX_FILE_BYTES = DEFAULT_WORKSPACE_INDEX_MAX_FILE_KB * 1024;
const MAX_INDEXED_FILES = DEFAULT_WORKSPACE_INDEX_MAX_FILES;
const DEFAULT_MAX_ROWS = DEFAULT_WORKSPACE_INDEX_MAX_ROWS;
const DEFAULT_MAX_CHARS = DEFAULT_WORKSPACE_INDEX_MAX_CHARS;
export { DEFAULT_WORKSPACE_INDEX_MIN_FILES };

/**
 * Pure decision gate (mirrored in `bend/cost_optimization.bend`):
 * `workspace_index` is granted to a turn ONLY when enabled, the gateway is active, and the workspace
 * meets the minimum file threshold.
 */
export function workspaceIndexGranted(o: { enabled: boolean; fileCountMeetsMin: boolean; hasGateway: boolean }): boolean {
  return o.enabled && o.fileCountMeetsMin && o.hasGateway;
}

/**
 * Pure file eligibility rule (mirrored in `bend/cost_optimization.bend`):
 * symlinks, sensitive files, skipped/hidden directories, protected paths, and oversized files are NEVER indexed.
 */
export function workspaceFileIndexable(o: {
  isSymlink: boolean;
  isSensitive: boolean;
  inSkipDir: boolean;
  withinSize: boolean;
  protectedPath: boolean;
}): boolean {
  return !o.isSymlink && !o.isSensitive && !o.inSkipDir && o.withinSize && !o.protectedPath;
}

/**
 * Pure SQL safety rule (mirrored in `bend/cost_optimization.bend`):
 * ONLY a single read-only SELECT/WITH statement with no write/admin keywords and within length limit passes.
 */
export function workspaceSqlAllowed(o: {
  startsSelectOrWith: boolean;
  singleStatement: boolean;
  hasWriteKeyword: boolean;
  withinLength: boolean;
}): boolean {
  return o.startsSelectOrWith && o.singleStatement && !o.hasWriteKeyword && o.withinLength;
}

const CASE_INSENSITIVE_FS = process.platform === 'win32' || process.platform === 'darwin';
const MAX_PRESCAN_ENTRIES = 20_000;

function normalizeProtectedRoots(protectedRoots: readonly string[]): string[] {
  return protectedRoots.map((p) => {
    const r = resolve(realPath(p));
    return CASE_INSENSITIVE_FS ? r.toLowerCase() : r;
  });
}

function isUnderNormalizedProtected(fullPath: string, normalizedRoots: readonly string[]): boolean {
  if (!normalizedRoots.length) return false;
  const resolved = CASE_INSENSITIVE_FS ? resolve(fullPath).toLowerCase() : resolve(fullPath);
  for (const base of normalizedRoots) {
    if (resolved === base || resolved.startsWith(base + sep)) return true;
  }
  return false;
}

/** Probe only the first 4 KB of a larger file for NUL bytes so binary blobs aren't read whole into RAM. */
function isBinaryFilePrefix(filePath: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(filePath, 'r');
    const probe = Buffer.allocUnsafe(4096);
    const n = readSync(fd, probe, 0, probe.length, 0);
    for (let i = 0; i < n; i++) if (probe[i] === 0) return true;
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * Fast early-exit check for whether `root` contains at least `minFiles` indexable files.
 * Stops walking immediately once the threshold or pre-scan entry budget is reached (typically < 2ms).
 */
export function workspaceHasMinFiles(
  root: string,
  minFiles: number,
  protectedPaths: readonly string[] = [],
  maxFileBytes: number = MAX_FILE_BYTES,
): boolean {
  if (minFiles <= 0) return true;
  let realRoot: string;
  try {
    if (!statSync(root).isDirectory()) return false;
    realRoot = realPath(root);
  } catch {
    return false;
  }
  const prot = normalizeProtectedRoots(protectedPaths);
  let count = 0;
  let visited = 0;

  const walk = (dir: string): boolean => {
    if (visited >= MAX_PRESCAN_ENTRIES) return false;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const entry of entries) {
      if (++visited > MAX_PRESCAN_ENTRIES) return false;
      if (entry.isSymbolicLink()) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
        if (isUnderNormalizedProtected(full, prot)) continue;
        if (walk(full)) return true;
        continue;
      }
      if (!entry.isFile()) continue;
      let st;
      try {
        st = lstatSync(full);
      } catch {
        continue;
      }
      if (!st.isFile()) continue;
      const indexable = workspaceFileIndexable({
        isSymlink: false,
        isSensitive: isSensitiveFile(entry.name),
        inSkipDir: false,
        withinSize: st.size <= maxFileBytes,
        protectedPath: isUnderNormalizedProtected(full, prot),
      });
      if (!indexable) continue;
      const rel = toPosix(relative(realRoot, full));
      if (!rel || rel === '..' || rel.startsWith('../') || isAbsolute(rel)) continue;
      if (++count >= minFiles) return true;
    }
    return false;
  };

  return walk(realRoot);
}

/** Sensitive filenames never indexed so secrets never enter the metadata tables. */
export function isSensitiveFile(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower === '.env' || lower.startsWith('.env.')) return true;
  if (lower === '.npmrc' || lower === '.netrc' || lower === '.pypirc' || lower === 'auth.json') return true;
  if (lower.endsWith('.pem') || lower.endsWith('.key') || lower.endsWith('.p12') || lower.endsWith('.pfx')) return true;
  if (lower.endsWith('.db') || lower.endsWith('.sqlite') || lower.endsWith('.sqlite3')) return true;
  if (
    lower === 'id_rsa' ||
    lower === 'id_ed25519' ||
    lower.includes('credential') ||
    lower.includes('secret') ||
    lower.includes('service-account') ||
    lower.includes('service_account')
  ) {
    return true;
  }
  return false;
}

export interface IndexedSymbol {
  name: string;
  kind: string;
  lineStart: number;
  lineEnd: number;
  signature: string;
}

export interface IndexedHeading {
  level: number;
  line: number;
  title: string;
  preview: string;
}

interface FileMeta {
  mtimeMs: number;
  size: number;
}

export interface WorkspaceIndexStats {
  files: number;
  symbols: number;
  headings: number;
  scanned: number;
  updated: number;
  removed: number;
  refreshMs: number;
}

export interface WorkspaceQueryResult {
  columns: string[];
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated: boolean;
  stats: WorkspaceIndexStats;
}

function toPosix(p: string): string {
  return sep === '\\' ? p.split(sep).join('/') : p;
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

function isBinary(buf: Buffer): boolean {
  const limit = Math.min(buf.length, 4096);
  for (let i = 0; i < limit; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

/** Extract code symbols (functions, classes, types, interfaces, methods) using fast deterministic patterns. */
export function extractSymbols(ext: string, lines: readonly string[]): IndexedSymbol[] {
  const out: IndexedSymbol[] = [];
  const total = lines.length;

  const push = (name: string, kind: string, lineIdx: number, raw: string) => {
    if (!name || name.length > 120) return;
    out.push({
      name,
      kind,
      lineStart: lineIdx + 1,
      lineEnd: Math.min(total, lineIdx + 1),
      signature: clip(raw, 140),
    });
  };

  if (ext === '.ts' || ext === '.tsx' || ext === '.js' || ext === '.jsx' || ext === '.mjs' || ext === '.cjs') {
    const fnRe = /^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*[<(]/;
    const classRe = /^(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)\b/;
    const ifaceRe = /^(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)\b/;
    const typeRe = /^(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*=/;
    const enumRe = /^(?:export\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)\b/;
    const constRe = /^export\s+(?:const|let)\s+([A-Za-z_$][\w$]*)\b/;
    const methodRe =
      /^\s{2}(?:public\s+|private\s+|protected\s+)?(?:static\s+)?(?:async\s+)?([A-Za-z_$][\w$]*)\s*\([^;]*\)\s*(?::\s*[^={]+)?\{/;
    const reserved = new Set(['if', 'for', 'while', 'switch', 'catch', 'constructor', 'return', 'else']);

    for (let i = 0; i < total; i++) {
      const line = lines[i]!;
      let m: RegExpExecArray | null;
      if ((m = fnRe.exec(line))) push(m[1]!, 'function', i, line);
      else if ((m = classRe.exec(line))) push(m[1]!, 'class', i, line);
      else if ((m = ifaceRe.exec(line))) push(m[1]!, 'interface', i, line);
      else if ((m = typeRe.exec(line))) push(m[1]!, 'type', i, line);
      else if ((m = enumRe.exec(line))) push(m[1]!, 'enum', i, line);
      else if ((m = constRe.exec(line))) push(m[1]!, 'const', i, line);
      else if ((m = methodRe.exec(line)) && !reserved.has(m[1]!)) push(m[1]!, 'method', i, line);
    }
  } else if (ext === '.py') {
    const defRe = /^(\s*)(?:async\s+)?def\s+([A-Za-z_][\w]*)\s*\(/;
    const classRe = /^(\s*)class\s+([A-Za-z_][\w]*)\b/;
    for (let i = 0; i < total; i++) {
      const line = lines[i]!;
      let m: RegExpExecArray | null;
      if ((m = classRe.exec(line))) push(m[2]!, 'class', i, line);
      else if ((m = defRe.exec(line))) push(m[2]!, m[1]!.length > 0 ? 'method' : 'function', i, line);
    }
  } else if (ext === '.go') {
    const fnRe = /^func\s+(?:\([^)]+\)\s+)?([A-Za-z_][\w]*)\s*[([ ]/;
    const typeRe = /^type\s+([A-Za-z_][\w]*)\s+(struct|interface)\b/;
    for (let i = 0; i < total; i++) {
      const line = lines[i]!;
      let m: RegExpExecArray | null;
      if ((m = fnRe.exec(line))) push(m[1]!, line.startsWith('func (') ? 'method' : 'function', i, line);
      else if ((m = typeRe.exec(line))) push(m[1]!, m[2]!, i, line);
    }
  } else if (ext === '.rs') {
    const fnRe = /^(?:\s*)(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_][\w]*)\b/;
    const typeRe = /^(?:pub(?:\([^)]*\))?\s+)?(struct|enum|trait)\s+([A-Za-z_][\w]*)\b/;
    for (let i = 0; i < total; i++) {
      const line = lines[i]!;
      let m: RegExpExecArray | null;
      if ((m = typeRe.exec(line))) push(m[2]!, m[1]!, i, line);
      else if ((m = fnRe.exec(line))) push(m[1]!, 'function', i, line);
    }
  }

  // Approximate lineEnd for each symbol using the next symbol's start line.
  for (let i = 0; i < out.length; i++) {
    const next = out[i + 1];
    out[i]!.lineEnd = next ? Math.max(out[i]!.lineStart, next.lineStart - 1) : total;
  }
  return out;
}

const SECRET_KEY_RE = /(?:^|[_-])(?:secret|token|password|passwd|api_?key|private_?key|access_?key|auth|credential)s?(?:$|[_-])/i;

/** Extract structured headings, metadata keys, and section previews from docs, logs, and config files. */
export function extractHeadings(ext: string, lines: readonly string[], rawText: string): { summary: string; headings: IndexedHeading[] } {
  const headings: IndexedHeading[] = [];
  let summary = '';

  const nextPreview = (idx: number): string => {
    const acc: string[] = [];
    for (let j = idx + 1; j < Math.min(lines.length, idx + 6); j++) {
      const s = lines[j]!.trim();
      if (!s || s.startsWith('#') || s.startsWith('---') || s.startsWith('===')) {
        if (acc.length) break;
        continue;
      }
      acc.push(s);
      if (acc.join(' ').length >= 140) break;
    }
    return clip(acc.join(' '), 160);
  };

  if (ext === '.json') {
    try {
      const parsed = JSON.parse(rawText) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const entries = Object.entries(parsed as Record<string, unknown>);
        const titleKeys = ['title', 'name', 'document', 'subject', 'service', 'id', 'description', 'summary'];
        const summaryParts: string[] = [];
        for (const [k, v] of entries.slice(0, 40)) {
          const valPreview = SECRET_KEY_RE.test(k)
            ? '[redacted]'
            : typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
              ? clip(String(v), 120)
              : Array.isArray(v)
                ? `[array(${v.length})]`
                : v && typeof v === 'object'
                  ? `{keys: ${Object.keys(v as Record<string, unknown>)
                      .slice(0, 6)
                      .join(', ')}}`
                  : 'null';
          headings.push({ level: 1, line: 1, title: k, preview: valPreview });
          if (titleKeys.includes(k.toLowerCase()) && (typeof v === 'string' || typeof v === 'number')) {
            summaryParts.push(`${k}: ${clip(String(v), 60)}`);
          }
        }
        summary = clip(
          summaryParts.join(' | ') ||
            `JSON keys: ${entries
              .slice(0, 8)
              .map(([k]) => k)
              .join(', ')}`,
          180,
        );
      } else if (Array.isArray(parsed)) {
        summary = `JSON array (${parsed.length} items)`;
      }
    } catch {
      // Fall through to text summary
    }
  }

  if (!headings.length) {
    const mdHeadingRe = /^(#{1,4})\s+(.+?)\s*#*\s*$/;
    const kvRe = /^([A-Za-z][A-Za-z0-9 _-]{1,32}):\s+(.{2,160})$/;
    const sectionRe = /^\[([A-Za-z0-9_.\-/ ]{1,60})\]\s*$/;
    const keyMetaParts: string[] = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      let m: RegExpExecArray | null;
      if ((m = mdHeadingRe.exec(line))) {
        const title = clip(m[2]!, 140);
        headings.push({ level: m[1]!.length, line: i + 1, title, preview: nextPreview(i) });
        if (!summary) summary = title;
      } else if ((m = sectionRe.exec(line))) {
        const title = clip(m[1]!, 120);
        headings.push({ level: 1, line: i + 1, title, preview: nextPreview(i) });
        if (!summary) summary = `[${title}]`;
      } else if (i < 25 && (m = kvRe.exec(line))) {
        const key = m[1]!.trim();
        const val = SECRET_KEY_RE.test(key) ? '[redacted]' : clip(m[2]!, 120);
        headings.push({ level: 2, line: i + 1, title: key, preview: val });
        if (keyMetaParts.length < 4 && val !== '[redacted]') keyMetaParts.push(`${key}: ${val}`);
      }
      if (headings.length >= 120) break;
    }

    if (!summary && keyMetaParts.length) summary = clip(keyMetaParts.join(' | '), 180);
  }

  if (!summary) {
    for (let i = 0; i < Math.min(lines.length, 20); i++) {
      const s = lines[i]!.trim();
      if (s && !s.startsWith('import ') && !s.startsWith('package ') && !s.startsWith('/*') && s !== '*' && s !== '*/') {
        summary = clip(s, 160);
        break;
      }
    }
  }

  return { summary, headings };
}

const FORBIDDEN_SQL_RE =
  /\b(?:INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|ATTACH|DETACH|PRAGMA|VACUUM|REINDEX|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|LOAD_EXTENSION|RECURSIVE)\b/i;

/** Validate that a SQL query is strictly a single read-only SELECT / WITH statement. */
export function assertReadOnlySql(sql: string): string {
  const trimmed = sql.trim().replace(/;+\s*$/, '');
  if (!trimmed) throw new Error('SQL query must not be empty.');
  const withinLength = trimmed.length <= 4000;
  // Lex string literals and SQL comments in a single pass so comments cannot open quotes
  // and quotes cannot open comments. Reject unterminated block comments or quotes.
  const stripped = trimmed
    .replace(/'(?:''|[^'])*'|"(?:""|[^"])*"|--[^\n]*|\/\*[\s\S]*?\*\//g, (tok) =>
      tok.startsWith("'") ? "''" : tok.startsWith('"') ? '""' : ' ',
    )
    .trim();
  const withoutCleanLiterals = stripped.replace(/''/g, '').replace(/""/g, '');
  const hasUnterminated = stripped.includes('/*') || withoutCleanLiterals.includes("'") || withoutCleanLiterals.includes('"');
  const singleStatement = !stripped.includes(';') && !hasUnterminated;
  const startsSelectOrWith = /^(?:SELECT|WITH)\b/i.test(stripped);
  const hasWriteKeyword = FORBIDDEN_SQL_RE.test(stripped);
  if (!workspaceSqlAllowed({ startsSelectOrWith, singleStatement, hasWriteKeyword, withinLength })) {
    if (!withinLength) throw new Error('SQL query is too long (max 4000 chars).');
    if (!singleStatement) throw new Error('Only a single well-formed SQL SELECT statement is allowed.');
    if (!startsSelectOrWith) throw new Error('Only read-only SELECT (or WITH ... SELECT) statements are allowed.');
    throw new Error('Write, recursive, or administrative SQL keywords are not permitted.');
  }
  return trimmed;
}

export interface WorkspaceIndexLimits {
  maxFileBytes?: number;
  maxFiles?: number;
}

/**
 * Incremental in-memory SQLite metadata index for a single workspace directory.
 */
export class WorkspaceMetadataIndex {
  private readonly db: DatabaseSync;
  private readonly known = new Map<string, FileMeta>();
  private readonly root: string;
  private readonly maxFiles: number;
  private readonly maxFileBytes: number;
  private readonly limits?: () => WorkspaceIndexLimits;
  private readonly protectedPaths: () => readonly string[];

  constructor(
    root: string,
    o: {
      maxFiles?: number;
      maxFileBytes?: number;
      limits?: () => WorkspaceIndexLimits;
      protectedPaths?: () => readonly string[];
    } = {},
  ) {
    this.root = root;
    this.maxFiles = o.maxFiles ?? MAX_INDEXED_FILES;
    this.maxFileBytes = o.maxFileBytes ?? MAX_FILE_BYTES;
    this.limits = o.limits;
    this.protectedPaths = o.protectedPaths ?? (() => []);
    this.db = new DatabaseSync(':memory:');
    this.db.exec(`
      CREATE TABLE files (
        path TEXT PRIMARY KEY,
        dir TEXT NOT NULL,
        name TEXT NOT NULL,
        ext TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        lines INTEGER NOT NULL,
        kind TEXT NOT NULL,
        summary TEXT NOT NULL
      );
      CREATE TABLE symbols (
        path TEXT NOT NULL,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        line_start INTEGER NOT NULL,
        line_end INTEGER NOT NULL,
        signature TEXT NOT NULL
      );
      CREATE TABLE headings (
        path TEXT NOT NULL,
        level INTEGER NOT NULL,
        line INTEGER NOT NULL,
        title TEXT NOT NULL,
        preview TEXT NOT NULL
      );
      CREATE INDEX idx_files_ext ON files(ext);
      CREATE INDEX idx_files_dir ON files(dir);
      CREATE INDEX idx_symbols_name ON symbols(name);
      CREATE INDEX idx_symbols_path ON symbols(path);
      CREATE INDEX idx_headings_path ON headings(path);
      CREATE INDEX idx_headings_title ON headings(title);
    `);
  }

  /** Incrementally scan the workspace directory, updating only added/modified/deleted files. */
  refresh(extraProtectedPaths: readonly string[] = []): WorkspaceIndexStats {
    const t0 = performance.now();
    const seen = new Map<string, { full: string; mtimeMs: number; size: number }>();
    const prot = normalizeProtectedRoots([...this.protectedPaths(), ...extraProtectedPaths]);
    const realRoot = realPath(this.root);
    const live = this.limits?.();
    const maxFiles = live?.maxFiles ?? this.maxFiles;
    const maxFileBytes = live?.maxFileBytes ?? this.maxFileBytes;

    const walk = (dir: string) => {
      if (seen.size >= maxFiles) return;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (seen.size >= maxFiles) return;
        if (entry.isSymbolicLink()) continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
          if (isUnderNormalizedProtected(full, prot)) continue;
          walk(full);
          continue;
        }
        if (!entry.isFile()) continue;
        let st;
        try {
          st = lstatSync(full);
        } catch {
          continue;
        }
        if (!st.isFile()) continue;
        const indexable = workspaceFileIndexable({
          isSymlink: false,
          isSensitive: isSensitiveFile(entry.name),
          inSkipDir: false,
          withinSize: st.size <= maxFileBytes,
          protectedPath: isUnderNormalizedProtected(full, prot),
        });
        if (!indexable) continue;
        const rel = toPosix(relative(realRoot, full));
        if (!rel || rel === '..' || rel.startsWith('../') || isAbsolute(rel)) continue;
        seen.set(rel, { full, mtimeMs: st.mtimeMs, size: st.size });
      }
    };

    try {
      if (statSync(realRoot).isDirectory()) walk(realRoot);
    } catch {
      // root missing
    }

    const delFile = prepareCached(this.db, 'DELETE FROM files WHERE path = ?');
    const delSym = prepareCached(this.db, 'DELETE FROM symbols WHERE path = ?');
    const delHead = prepareCached(this.db, 'DELETE FROM headings WHERE path = ?');
    const insFile = prepareCached(
      this.db,
      'INSERT OR REPLACE INTO files(path, dir, name, ext, size_bytes, lines, kind, summary) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const insSym = prepareCached(
      this.db,
      'INSERT INTO symbols(path, name, kind, line_start, line_end, signature) VALUES (?, ?, ?, ?, ?, ?)',
    );
    const insHead = prepareCached(this.db, 'INSERT INTO headings(path, level, line, title, preview) VALUES (?, ?, ?, ?, ?)');

    let removed = 0;
    let updated = 0;

    this.db.exec('PRAGMA query_only = OFF; BEGIN');
    try {
      for (const oldPath of [...this.known.keys()]) {
        if (!seen.has(oldPath)) {
          delFile.run(oldPath);
          delSym.run(oldPath);
          delHead.run(oldPath);
          this.known.delete(oldPath);
          removed++;
        }
      }

      for (const [rel, info] of seen) {
        const prev = this.known.get(rel);
        if (prev && prev.mtimeMs === info.mtimeMs && prev.size === info.size) continue;
        // Skip reading multi-KB binary files whole by probing only the first 4 KB for NUL bytes first.
        if (info.size > 4096) {
          let binary: boolean;
          try {
            binary = isBinaryFilePrefix(info.full);
          } catch {
            continue;
          }
          if (binary) {
            delFile.run(rel);
            delSym.run(rel);
            delHead.run(rel);
            this.known.set(rel, { mtimeMs: info.mtimeMs, size: info.size });
            continue;
          }
        }
        let buf: Buffer;
        try {
          buf = readFileSync(info.full);
        } catch {
          continue;
        }
        if (isBinary(buf)) {
          delFile.run(rel);
          delSym.run(rel);
          delHead.run(rel);
          this.known.set(rel, { mtimeMs: info.mtimeMs, size: info.size });
          continue;
        }
        const text = buf.toString('utf8');
        const lines = text.split(/\r?\n/);
        const ext = extname(rel).toLowerCase();
        const kind = CODE_EXTS.has(ext) ? 'code' : DOC_EXTS.has(ext) ? 'doc' : 'other';
        const dir = toPosix(dirname(rel));
        const name = basename(rel);

        delSym.run(rel);
        delHead.run(rel);

        const symbols = CODE_EXTS.has(ext) ? extractSymbols(ext, lines) : [];
        const { summary, headings } = extractHeadings(ext, lines, text);
        const fileSummary =
          summary ||
          (symbols.length
            ? `Exports/defines: ${symbols
                .slice(0, 6)
                .map((s) => s.name)
                .join(', ')}`
            : '');

        insFile.run(rel, dir === '.' ? '' : dir, name, ext, info.size, lines.length, kind, fileSummary);
        for (const s of symbols) insSym.run(rel, s.name, s.kind, s.lineStart, s.lineEnd, s.signature);
        for (const h of headings) insHead.run(rel, h.level, h.line, h.title, h.preview);

        this.known.set(rel, { mtimeMs: info.mtimeMs, size: info.size });
        updated++;
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    const counts = this.db
      .prepare('SELECT (SELECT COUNT(*) FROM files) AS f, (SELECT COUNT(*) FROM symbols) AS s, (SELECT COUNT(*) FROM headings) AS h')
      .get() as { f: number; s: number; h: number };

    return {
      files: counts.f,
      symbols: counts.s,
      headings: counts.h,
      scanned: seen.size,
      updated,
      removed,
      refreshMs: Math.round((performance.now() - t0) * 10) / 10,
    };
  }

  /** Execute a read-only SQL SELECT query after incrementally refreshing the index. */
  query(sql: string, o: { maxRows?: number; maxChars?: number; extraProtectedPaths?: readonly string[] } = {}): WorkspaceQueryResult {
    const clean = assertReadOnlySql(sql);
    const stats = this.refresh(o.extraProtectedPaths);
    const maxRows = Math.min(Math.max(o.maxRows ?? DEFAULT_MAX_ROWS, 1), 500);
    const maxChars = Math.min(Math.max(o.maxChars ?? DEFAULT_MAX_CHARS, 500), 64_000);

    this.db.exec('PRAGMA query_only = ON');
    try {
      const stmt = this.db.prepare(clean);
      const rows: Record<string, unknown>[] = [];
      let truncated = false;
      let chars = 2;
      for (const rawRow of stmt.iterate()) {
        const row = rawRow as Record<string, unknown>;
        if (rows.length >= maxRows) {
          truncated = true;
          break;
        }
        const serialized = JSON.stringify(row);
        if (rows.length > 0 && chars + serialized.length + 1 > maxChars) {
          truncated = true;
          break;
        }
        rows.push(row);
        chars += serialized.length + 1;
      }
      const columns = rows.length ? Object.keys(rows[0]!) : [];
      return { columns, rows, rowCount: rows.length, truncated, stats };
    } finally {
      this.db.exec('PRAGMA query_only = OFF');
    }
  }

  close(): void {
    this.db.close();
  }
}

const DEFAULT_WORKSPACE_INDEX_IDLE_TTL_MS = 30 * 60_000;

/** Shared per-workspace index cache (LRU + idle-TTL bounded so long-running servers release `:memory:` SQLite RAM). */
export class WorkspaceIndexRegistry {
  private readonly cache = new Map<string, { index: WorkspaceMetadataIndex; lastUsedAt: number }>();
  private readonly maxEntries: number;
  private readonly idleTtlMs: number;
  private readonly now: () => number;
  private readonly protectedPaths?: () => readonly string[];
  private readonly limits?: () => WorkspaceIndexLimits;
  private sweepTimer?: NodeJS.Timeout;

  constructor(
    maxEntries = 8,
    o: { protectedPaths?: () => readonly string[]; limits?: () => WorkspaceIndexLimits; idleTtlMs?: number; now?: () => number } = {},
  ) {
    this.maxEntries = maxEntries;
    this.idleTtlMs = o.idleTtlMs ?? DEFAULT_WORKSPACE_INDEX_IDLE_TTL_MS;
    this.now = o.now ?? Date.now;
    this.protectedPaths = o.protectedPaths;
    this.limits = o.limits;
  }

  /** Number of in-memory SQLite workspace indexes currently resident. */
  size(): number {
    return this.cache.size;
  }

  /** Close and evict any `:memory:` workspace indexes untouched for at least `idleTtlMs`. */
  sweepIdle(): number {
    if (this.idleTtlMs <= 0 || !this.cache.size) return 0;
    const cutoff = this.now() - this.idleTtlMs;
    let evicted = 0;
    for (const [root, entry] of this.cache) {
      if (entry.lastUsedAt <= cutoff) {
        entry.index.close();
        this.cache.delete(root);
        evicted++;
      }
    }
    if (!this.cache.size && this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = undefined;
    }
    return evicted;
  }

  private ensureSweepTimer(): void {
    if (this.sweepTimer || this.idleTtlMs <= 0) return;
    const intervalMs = Math.max(1000, Math.min(5 * 60_000, Math.floor(this.idleTtlMs / 2)));
    this.sweepTimer = setInterval(() => this.sweepIdle(), intervalMs);
    this.sweepTimer.unref();
  }

  forRoot(root: string): WorkspaceMetadataIndex {
    this.sweepIdle();
    const existing = this.cache.get(root);
    if (existing) {
      // Touch for LRU order
      this.cache.delete(root);
      existing.lastUsedAt = this.now();
      this.cache.set(root, existing);
      return existing.index;
    }
    if (this.cache.size >= this.maxEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) {
        this.cache.get(oldest)?.index.close();
        this.cache.delete(oldest);
      }
    }
    const index = new WorkspaceMetadataIndex(root, {
      ...(this.protectedPaths ? { protectedPaths: this.protectedPaths } : {}),
      ...(this.limits ? { limits: this.limits } : {}),
    });
    this.cache.set(root, { index, lastUsedAt: this.now() });
    this.ensureSweepTimer();
    return index;
  }

  closeAll(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = undefined;
    }
    for (const entry of this.cache.values()) entry.index.close();
    this.cache.clear();
  }
}

export const WORKSPACE_INDEX_SCHEMA_DOC = [
  'Tables in workspace_index (SQLite, read-only SELECT):',
  '- files(path, dir, name, ext, size_bytes, lines, kind, summary)',
  '- symbols(path, name, kind, line_start, line_end, signature)  -- TS/JS, Python, Go, Rust',
  '- headings(path, level, line, title, preview)  -- Markdown headings, JSON keys, metadata headers',
].join('\n');

/**
 * Harness Relay MCP gateway tool: `workspace_index`.
 * Read-only, incrementally refreshed on every call, zero prompt-cache invalidation.
 */
export function workspaceIndexTool(
  registry: WorkspaceIndexRegistry = new WorkspaceIndexRegistry(),
  o: { offered?: () => boolean; defaultMaxRows?: () => number; defaultMaxChars?: () => number } = {},
): GatewayTool {
  return {
    name: 'workspace_index',
    group: 'workspace',
    tier: 'read',
    ...(o.offered ? { offered: o.offered } : {}),
    description:
      'Run a single read-only SQLite SELECT query over the incrementally indexed workspace metadata database to find files, code symbols (functions/classes/interfaces/methods with line ranges), and document headings/metadata in one call instead of multiple directory listings or grep rounds.\n' +
      WORKSPACE_INDEX_SCHEMA_DOC,
    inputSchema: {
      type: 'object',
      properties: {
        sql: {
          type: 'string',
          description:
            "A single read-only SQLite SELECT query over tables `files`, `symbols`, and `headings`. Example: SELECT path, name, line_start, line_end FROM symbols WHERE name LIKE '%Gateway%' LIMIT 20",
        },
        max_rows: {
          type: 'integer',
          minimum: 1,
          maximum: 500,
          description: 'Optional row cap (default 100).',
        },
      },
      required: ['sql'],
      additionalProperties: false,
    },
    describe: (args) => ({
      title: 'Query workspace metadata index',
      detail: typeof args.sql === 'string' ? clip(args.sql, 120) : undefined,
    }),
    run: async (args, ctx) => {
      const sql = typeof args.sql === 'string' ? args.sql : '';
      const maxRows =
        typeof args.max_rows === 'number' && Number.isFinite(args.max_rows) ? Math.floor(args.max_rows) : o.defaultMaxRows?.();
      const maxChars = o.defaultMaxChars?.();
      try {
        const res = registry.forRoot(ctx.cwd).query(sql, {
          ...(maxRows !== undefined ? { maxRows } : {}),
          ...(maxChars !== undefined ? { maxChars } : {}),
          ...(ctx.protectedPaths?.length ? { extraProtectedPaths: ctx.protectedPaths } : {}),
        });
        const payload = {
          rows: res.rows,
          rowCount: res.rowCount,
          truncated: res.truncated,
          index: {
            files: res.stats.files,
            symbols: res.stats.symbols,
            headings: res.stats.headings,
            refreshMs: res.stats.refreshMs,
          },
        };
        return { text: JSON.stringify(payload) };
      } catch (err) {
        return { text: `workspace_index error: ${(err as Error).message}`, isError: true };
      }
    },
  };
}
