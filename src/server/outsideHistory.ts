import { closeSync, fstatSync, lstatSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { OutsideCli, OutsideFolder } from '../shared/types';

/*
 * The user's own sessions with the CLIs outside Harness Relay, read for suggestions to explore
 * (`src/server/suggestions.ts`) only while the user allows it (Settings → Advanced → Labs). What is read:
 * the prompts the user typed, never the CLIs' replies, tool calls or files, from the sessions changed since
 * the last pass, the latest first, within `SUGGESTION_LIMITS`; secrets that look like keys or tokens are
 * blanked (`redactSecrets()`).
 *
 * - Claude Code keeps a session as `<config>/projects/<project>/<id>.jsonl` (`CLAUDE_CONFIG_DIR`, else
 *   `~/.claude`). A session a program ran (`claude -p`, the SDK: Harness Relay's own runs, whose entries say
 *   `entrypoint: "sdk-cli"`), a subagent's (`isSidechain`) and what Claude Code adds itself (`isMeta`, its
 *   commands' output, tool results) are left out.
 * - Codex keeps one as `<home>/sessions/YYYY/MM/DD/rollout-*.jsonl` (`CODEX_HOME`, else `~/.codex`), its
 *   first line the session's `session_meta`: one Harness Relay ran (`originator: "harness_relay"`, the name
 *   it gives `codex app-server`) or a subagent's (a `source` that is not a string) is left out, and so is a
 *   file whose first line says nothing of where it came from. The prompts are its `user_message` events, or
 *   where it has none its user messages, without the instructions and context Codex adds to them.
 *
 * Nothing here follows a link, and a file is read in part only: its head (for Codex's first line) and its
 * last `TAIL_BYTES`, where the latest prompts are.
 */

/** How much of a session file's end is read: its latest prompts. */
export const TAIL_BYTES = 2 * 1024 * 1024;
/** How much of a Codex session's head is read for its first line (which holds its instructions too). */
const HEAD_BYTES = 512 * 1024;
/** A prompt's length as given, at most. */
export const PROMPT_CHARS = 400;
/** Files looked at for one CLI, at most (the latest changed): the rest are older than what is read anyway. */
const CANDIDATES = 200;

export interface OutsideSession {
  cli: OutsideCli;
  /** The folder the session worked in. */
  project?: string;
  /** When its file last changed. */
  at: number;
  /** The user's prompts since the last pass, the oldest first, each cut and with secrets blanked. */
  prompts: string[];
}

/** Where each CLI keeps its sessions for the user running the server. */
export function outsideFolders(env: NodeJS.ProcessEnv = process.env, home = homedir()): OutsideFolder[] {
  const dirs: Record<OutsideCli, string> = {
    claude: join(env.CLAUDE_CONFIG_DIR?.trim() || join(home, '.claude'), 'projects'),
    codex: join(env.CODEX_HOME?.trim() || join(home, '.codex'), 'sessions'),
  };
  return (Object.keys(dirs) as OutsideCli[]).map((cli) => ({ cli, path: dirs[cli], found: isDir(dirs[cli]) }));
}

function isDir(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The entries of a folder that are real folders or files (no links), or none when it cannot be read. */
function entries(dir: string, want: 'dir' | 'file'): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => (want === 'dir' ? e.isDirectory() : e.isFile()))
      .map((e) => e.name);
  } catch {
    return [];
  }
}

interface Candidate {
  cli: OutsideCli;
  path: string;
  mtime: number;
}

/** Claude Code's session files changed since `since`. */
function claudeCandidates(root: string, since: number): Candidate[] {
  const out: Candidate[] = [];
  for (const project of entries(root, 'dir')) {
    const dir = join(root, project);
    for (const name of entries(dir, 'file')) {
      if (!name.endsWith('.jsonl')) continue;
      const mtime = mtimeOf(join(dir, name));
      if (mtime > since) out.push({ cli: 'claude', path: join(dir, name), mtime });
    }
  }
  return out;
}

/** Codex's session files changed since `since`: only the day folders from the day before it on. */
function codexCandidates(root: string, since: number): Candidate[] {
  const from = new Date(since - 24 * 3_600_000);
  const day = (y: number, m: number, d: number) => y * 10_000 + m * 100 + d;
  const first = since > 0 ? day(from.getFullYear(), from.getMonth() + 1, from.getDate()) : 0;
  const out: Candidate[] = [];
  for (const y of entries(root, 'dir')) {
    if (!/^\d{4}$/.test(y)) continue;
    for (const m of entries(join(root, y), 'dir')) {
      if (!/^\d{2}$/.test(m)) continue;
      for (const d of entries(join(root, y, m), 'dir')) {
        if (!/^\d{2}$/.test(d) || day(Number(y), Number(m), Number(d)) < first) continue;
        const dir = join(root, y, m, d);
        for (const name of entries(dir, 'file')) {
          if (!name.startsWith('rollout-') || !name.endsWith('.jsonl')) continue;
          const mtime = mtimeOf(join(dir, name));
          if (mtime > since) out.push({ cli: 'codex', path: join(dir, name), mtime });
        }
      }
    }
  }
  return out;
}

function mtimeOf(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

/** A file's head (up to `HEAD_BYTES`) and its last `TAIL_BYTES` (its whole when it is that short), as text. */
function readParts(path: string): { head: string; tail: string; whole: boolean } | undefined {
  let fd: number | undefined;
  try {
    // No link is followed: a session file is a file of its own.
    if (!lstatSync(path).isFile()) return undefined;
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size;
    const read = (at: number, length: number) => {
      const buf = Buffer.alloc(length);
      const n = readSync(fd!, buf, 0, length, at);
      return buf.subarray(0, n).toString('utf8');
    };
    if (size <= TAIL_BYTES) {
      const text = read(0, size);
      return { head: text, tail: text, whole: true };
    }
    return { head: read(0, Math.min(HEAD_BYTES, size)), tail: read(size - TAIL_BYTES, TAIL_BYTES), whole: false };
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** The lines of a text read from a file's end: the first one, cut in the middle, left out. */
function tailLines(tail: string, whole: boolean): string[] {
  const lines = tail.split('\n');
  if (!whole) lines.shift();
  return lines.filter((l) => l.trim());
}

function parse(line: string): Record<string, any> | undefined {
  try {
    const v: unknown = JSON.parse(line);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : undefined;
  } catch {
    return undefined;
  }
}

const timeOf = (v: unknown): number => (typeof v === 'string' ? Date.parse(v) || 0 : 0);

/** Text a CLI adds to the user's turn by itself: its commands, their output, reminders, interruptions. */
const ADDED = /^\s*(<[a-z][\w-]*[\s>]|Caveat: |\[Request interrupted|# AGENTS\.md instructions|# Context from my IDE setup)/;

/** The text blocks of a message's content (a string, or a list of blocks), without what the CLI added. */
function typed(content: unknown, blockType: string): string[] {
  const texts =
    typeof content === 'string'
      ? [content]
      : Array.isArray(content)
        ? content.flatMap((b: any) => (b && b.type === blockType && typeof b.text === 'string' ? [b.text as string] : []))
        : [];
  return texts.map((t) => t.trim()).filter((t) => t && !ADDED.test(t));
}

/**
 * The prompts the user typed in a Claude Code session, with its folder: none (`own: false`) for a session
 * a program ran (an `sdk-*` entrypoint, such as Harness Relay's runs) or a subagent's.
 */
export function claudePrompts(lines: readonly string[], since = 0): { own: boolean; project?: string; prompts: string[] } {
  let project: string | undefined;
  const prompts: string[] = [];
  for (const line of lines) {
    const e = parse(line);
    if (!e || e.type !== 'user') continue;
    if (typeof e.entrypoint === 'string' && e.entrypoint.startsWith('sdk')) return { own: false, prompts: [] };
    if (e.isSidechain === true) return { own: false, prompts: [] };
    if (typeof e.cwd === 'string') project = e.cwd;
    if (e.isMeta === true || e.isCompactSummary === true) continue;
    if (since && timeOf(e.timestamp) <= since) continue;
    prompts.push(...typed(e.message?.content, 'text'));
  }
  return { own: true, ...(project ? { project } : {}), prompts };
}

/**
 * The prompts the user typed in a Codex session, with its folder: none (`own: false`) for one Harness
 * Relay ran, a subagent's, or one whose first line (`head`'s) is not its `session_meta`.
 */
export function codexPrompts(head: string, lines: readonly string[], since = 0): { own: boolean; project?: string; prompts: string[] } {
  const end = head.indexOf('\n');
  const meta = end < 0 ? undefined : parse(head.slice(0, end));
  const p = meta?.type === 'session_meta' ? meta.payload : undefined;
  if (!p || typeof p !== 'object') return { own: false, prompts: [] };
  if (p.originator === 'harness_relay' || (p.source !== undefined && typeof p.source !== 'string')) return { own: false, prompts: [] };
  const project = typeof p.cwd === 'string' ? p.cwd : undefined;
  const events: string[] = [];
  const messages: string[] = [];
  for (const line of lines) {
    const e = parse(line);
    if (!e || (since && timeOf(e.timestamp) <= since)) continue;
    const q = e.payload;
    if (!q || typeof q !== 'object') continue;
    if (e.type === 'event_msg' && q.type === 'user_message' && typeof q.message === 'string') {
      const text = q.message.trim();
      if (text && !ADDED.test(text)) events.push(text);
    } else if (e.type === 'response_item' && q.type === 'message' && q.role === 'user') {
      messages.push(...typed(q.content, 'input_text'));
    }
  }
  return { own: true, ...(project ? { project } : {}), prompts: events.length ? events : messages };
}

/**
 * Secrets in text the user typed, blanked before anything is given to a model: API keys and tokens of
 * the common services, private keys, a bearer token, a URL's password, and a value given as a key,
 * token, secret or password.
 */
export function redactSecrets(text: string): string {
  return text
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[redacted]')
    .replace(
      /\b(sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abposr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|glpat-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{30,}|xai-[A-Za-z0-9]{20,})/g,
      '[redacted]',
    )
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/gi, '$1 [redacted]')
    .replace(/(\/\/[^/\s:@]+:)[^@\s/]+@/g, '$1[redacted]@')
    .replace(
      /\b(api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password|passwd)(\s*[:=]\s*)(["']?)[^\s"']{6,}\3/gi,
      '$1$2$3[redacted]$3',
    );
}

/** A prompt as given: one line of runs of space, cut at `PROMPT_CHARS`, secrets blanked. */
export function promptLine(text: string): string {
  const one = redactSecrets(text).replace(/\s+/g, ' ').trim();
  return one.length > PROMPT_CHARS ? one.slice(0, PROMPT_CHARS) + '…' : one;
}

export interface OutsideLimits {
  /** Sessions read, at most. */
  sessions: number;
  /** One session's prompts, in characters. */
  perSession: number;
  /** All sessions' prompts, in characters. */
  total: number;
}

/**
 * The user's own sessions with the CLIs (`folders`) that changed since `since`, the latest first, each
 * with the prompts typed since then (the latest kept when they are too long), within `limits`.
 */
export function readOutside(folders: readonly OutsideFolder[], since: number, limits: OutsideLimits): OutsideSession[] {
  const candidates = folders
    .flatMap((f) => {
      const found = f.cli === 'claude' ? claudeCandidates(f.path, since) : codexCandidates(f.path, since);
      return found.sort((a, b) => b.mtime - a.mtime).slice(0, CANDIDATES);
    })
    .sort((a, b) => b.mtime - a.mtime);
  const out: OutsideSession[] = [];
  let room = limits.total;
  for (const c of candidates) {
    if (out.length >= limits.sessions || room <= 0) break;
    const parts = readParts(c.path);
    if (!parts) continue;
    const lines = tailLines(parts.tail, parts.whole);
    const read = c.cli === 'claude' ? claudePrompts(lines, since) : codexPrompts(parts.head, lines, since);
    if (!read.own || !read.prompts.length) continue;
    // The latest prompts first, within the session's share and what is left in all.
    const kept: string[] = [];
    let used = 0;
    const cap = Math.min(limits.perSession, room);
    for (const p of [...read.prompts].reverse()) {
      const line = promptLine(p);
      if (!line) continue;
      if (used + line.length > cap) break;
      kept.unshift(line);
      used += line.length;
    }
    if (!kept.length) continue;
    room -= used;
    out.push({ cli: c.cli, ...(read.project ? { project: read.project } : {}), at: c.mtime, prompts: kept });
  }
  return out;
}
