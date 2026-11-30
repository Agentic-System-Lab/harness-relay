import { constants, lstatSync, type Dirent } from 'node:fs';
import { lstat, open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { OutsideCli, OutsideFolder } from '../shared/types';

/*
 * The user's own sessions with the coding-agent CLIs outside Harness Relay, read for suggestions to explore
 * (`src/server/suggestions.ts`) only while the user allows it (Settings → Advanced → Labs). What is read: the
 * prompts the user typed, never the CLIs' replies, tool calls or files, from the sessions changed since the
 * last pass, the latest first, within `SUGGESTION_LIMITS`; secrets that look like keys or tokens are blanked
 * (`redactSecrets()`).
 *
 * Each CLI has a reader (`READERS`): where it keeps its sessions, how to list those changed since a time, and
 * how to read one. A session Harness Relay ran is left out three ways:
 * - by the CLI's own mark, where it records that a program started it (Claude Code's `sdk-*` entrypoints,
 *   Codex's `originator: "harness_relay"`);
 * - by its id: every session a CLI reports for one of Harness Relay's runs is kept (`sessionLog` in
 *   `agents/index.ts`, the `cli_sessions` table), and none of those is read (`RelayRuns.ran`);
 * - by its age, for a CLI that marks nothing and whose runs of the default account share the user's own
 *   folder (`shared`): a session started before Harness Relay began keeping that list (`RelayRuns.since`)
 *   cannot be told apart, and is left out.
 * The open agents' runs are in Harness Relay's own homes, never in the user's folders.
 *
 * Nothing here follows a link (a folder's entries are taken as they are, and a file is opened with
 * `O_NOFOLLOW`), and files are read in part only, without blocking the server: a session file's head and its
 * last `TAIL_BYTES`, where the latest prompts are.
 */

/** How much of a session file's end is read: its latest prompts. */
export const TAIL_BYTES = 2 * 1024 * 1024;
/** How much of a session file's head is read: its first record (a Codex session's holds its instructions too). */
export const HEAD_BYTES = 512 * 1024;
/** A prompt's length as given, at most. */
export const PROMPT_CHARS = 400;
/** Sessions looked at for one CLI, at most (the latest changed): the rest are older than what is read anyway. */
const CANDIDATES = 200;

export interface OutsideSession {
  cli: OutsideCli;
  /** The folder the session worked in. */
  project?: string;
  /** When it last changed. */
  at: number;
  /** The user's prompts since the last pass, the oldest first, each cut and with secrets blanked. */
  prompts: string[];
}

/** What Harness Relay knows of its own runs' sessions (`Store.relayRanSession`, `Store.cliSessionsSince`). */
export interface RelayRuns {
  ran(cli: OutsideCli, sessionId: string): boolean;
  /** Since when it has kept them. */
  since: number;
}

/** One session a reader read: none of it (`own: false`) for one a program ran or a subagent's. */
export interface SessionRead {
  own: boolean;
  /** Its id, as the CLI reports it to Harness Relay. */
  id?: string;
  project?: string;
  /** When it started, where the reader can tell (else when it last changed counts). */
  started?: number;
  /** The prompts the user typed since the time asked for, the oldest first. */
  prompts: string[];
}

/** A session a reader found changed since the time asked for: when it last changed, and how to read it. */
export interface Candidate {
  cli: OutsideCli;
  at: number;
  read(since: number): Promise<SessionRead>;
}

/** How Harness Relay reads one CLI's own sessions. */
export interface OutsideReader {
  cli: OutsideCli;
  /** Where its sessions are for the user running the server (one or more places). */
  folders(env: NodeJS.ProcessEnv, home: string, platform: NodeJS.Platform): string[];
  /** Harness Relay's runs of its default account may land in the same place. */
  shared: boolean;
  /** It marks the sessions a program started (so that it needs no list for them). */
  marked: boolean;
  /** Its sessions under `folder` changed since `since`, the latest first. */
  list(folder: string, since: number): Promise<Candidate[]>;
}

// --- Files, without following a link and without blocking ------------------------------------------------

/** A folder's entries that are real folders or files (no links), or none when it cannot be read. */
export async function entries(dir: string, want: 'dir' | 'file'): Promise<string[]> {
  let list: Dirent[];
  try {
    list = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return list.filter((e) => (want === 'dir' ? e.isDirectory() : e.isFile())).map((e) => e.name);
}

export async function mtimeOf(path: string): Promise<number> {
  try {
    return (await stat(path)).mtimeMs;
  } catch {
    return 0;
  }
}

/** Whether a path is a folder of its own (not a link to one). */
export async function isDir(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** Opening flags: read-only, never through a link (Windows has no `O_NOFOLLOW`; links were left out when listing). */
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);

/**
 * A file's head (up to `HEAD_BYTES`) and its last `TAIL_BYTES` (its whole when it is that short), as text,
 * or only its head (`headOnly`).
 */
export async function readParts(path: string, headOnly = false): Promise<{ head: string; tail: string; whole: boolean } | undefined> {
  let fh: Awaited<ReturnType<typeof open>> | undefined;
  try {
    fh = await open(path, READ_FLAGS);
    const { size } = await fh.stat();
    const read = async (at: number, length: number) => {
      const buf = Buffer.alloc(length);
      const { bytesRead } = await fh!.read(buf, 0, length, at);
      return buf.subarray(0, bytesRead).toString('utf8');
    };
    const head = await read(0, Math.min(HEAD_BYTES, size));
    if (headOnly) return { head, tail: '', whole: size <= HEAD_BYTES };
    if (size <= TAIL_BYTES) return { head, tail: size <= HEAD_BYTES ? head : await read(0, size), whole: true };
    return { head, tail: await read(size - TAIL_BYTES, TAIL_BYTES), whole: false };
  } catch {
    return undefined;
  } finally {
    await fh?.close().catch(() => undefined);
  }
}

/** The lines of a text read from a file's end: the first one, cut in the middle, left out. */
export function tailLines(tail: string, whole: boolean): string[] {
  const lines = tail.split('\n');
  if (!whole) lines.shift();
  return lines.filter((l) => l.trim());
}

/** The whole lines of a file's head (a last one cut off left out). */
export function headLines(head: string, whole: boolean): string[] {
  const lines = head.split('\n');
  if (!whole) lines.pop();
  return lines.filter((l) => l.trim());
}

export function parse(line: string): Record<string, any> | undefined {
  try {
    const v: unknown = JSON.parse(line);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : undefined;
  } catch {
    return undefined;
  }
}

/** A time as a record gives it: an ISO string, or milliseconds (or seconds) since 1970; 0 when none. */
export function timeOf(v: unknown): number {
  if (typeof v === 'string') return Date.parse(v) || 0;
  if (typeof v === 'number' && Number.isFinite(v)) return v < 1e11 ? v * 1000 : v;
  return 0;
}

/** Text a CLI adds to the user's turn by itself: its commands, their output, reminders, interruptions, context. */
export const ADDED =
  /^\s*(<[a-z][\w-]*[\s>]|Caveat: |\[Request interrupted|# AGENTS\.md instructions|# Context from my IDE setup|\[Image #?\d*\]\s*$)/;

/** The text blocks of a message's content (a string, or a list of blocks of `blockType`), without what the CLI added. */
export function typed(content: unknown, blockType: string): string[] {
  const texts =
    typeof content === 'string'
      ? [content]
      : Array.isArray(content)
        ? content.flatMap((b: any) => (b && b.type === blockType && typeof b.text === 'string' ? [b.text as string] : []))
        : [];
  return texts.map((t) => t.trim()).filter((t) => t && !ADDED.test(t));
}

/** Folders below `root` `depth` levels down (only real folders), as paths. */
async function dirsBelow(root: string, depth: number): Promise<string[]> {
  let level = [root];
  for (let i = 0; i < depth; i++) {
    const next: string[] = [];
    for (const dir of level) for (const name of await entries(dir, 'dir')) next.push(join(dir, name));
    level = next;
  }
  return level;
}

/** The files in `dirs` whose name `pick` takes, changed since `since`. */
async function filesSince(
  dirs: readonly string[],
  since: number,
  pick: (name: string) => boolean,
): Promise<{ path: string; at: number }[]> {
  const out: { path: string; at: number }[] = [];
  for (const dir of dirs) {
    for (const name of await entries(dir, 'file')) {
      if (!pick(name)) continue;
      const at = await mtimeOf(join(dir, name));
      if (at > since) out.push({ path: join(dir, name), at });
    }
  }
  return out.sort((a, b) => b.at - a.at);
}

// --- Claude Code ---------------------------------------------------------------------------------------

/**
 * The prompts the user typed in a Claude Code session, with its folder: none (`own: false`) for a session
 * a program ran (an `sdk-*` entrypoint, such as Harness Relay's runs) or a subagent's.
 */
export function claudePrompts(lines: readonly string[], since = 0): SessionRead {
  let project: string | undefined;
  let id: string | undefined;
  const prompts: string[] = [];
  for (const line of lines) {
    const e = parse(line);
    if (!e || e.type !== 'user') continue;
    if (programRun(e)) return { own: false, prompts: [] };
    if (typeof e.cwd === 'string') project = e.cwd;
    if (typeof e.sessionId === 'string') id = e.sessionId;
    if (e.isMeta === true || e.isCompactSummary === true) continue;
    if (since && timeOf(e.timestamp) <= since) continue;
    prompts.push(...typed(e.message?.content, 'text'));
  }
  return { own: true, ...(id ? { id } : {}), ...(project ? { project } : {}), prompts };
}

/** A Claude Code record that says a program ran its session (`claude -p`, the SDK) or that it is a subagent's. */
const programRun = (e: Record<string, any>) =>
  (typeof e.entrypoint === 'string' && e.entrypoint.startsWith('sdk')) || e.isSidechain === true;

const claude: OutsideReader = {
  cli: 'claude',
  folders: (env, home) => [join(env.CLAUDE_CONFIG_DIR?.trim() || join(home, '.claude'), 'projects')],
  shared: true,
  marked: true,
  async list(root, since) {
    const files = await filesSince(await dirsBelow(root, 1), since, (n) => n.endsWith('.jsonl'));
    return files.map((f) => ({
      cli: 'claude' as const,
      at: f.at,
      async read(after) {
        // A program's session (Harness Relay's runs among them) says so from its first lines: not read further.
        const head = await readParts(f.path, true);
        if (!head) return { own: false, prompts: [] };
        if (
          headLines(head.head, head.whole).some(
            (l) => (l.includes('"sdk') || l.includes('"isSidechain":true')) && programRun(parse(l) ?? {}),
          )
        )
          return { own: false, prompts: [] };
        const parts = await readParts(f.path);
        if (!parts) return { own: false, prompts: [] };
        const read = claudePrompts(tailLines(parts.tail, parts.whole), after);
        // The file's name is the session's id.
        return { ...read, id: read.id ?? f.path.replace(/^.*[\\/]/, '').replace(/\.jsonl$/, '') };
      },
    }));
  },
};

// --- Codex -----------------------------------------------------------------------------------------------

/** The sources of the sessions the user typed in themselves: Codex's own UI and an editor's (the desktop app's too). */
const CODEX_TYPED_SOURCES = new Set(['cli', 'vscode']);

/**
 * The prompts the user typed in a Codex session, with its folder: none (`own: false`) for one Harness
 * Relay ran, one another program ran (`codex exec`, `codex mcp-server`, Codex's own internal runs), a
 * subagent's (a `source` that is not a string), or one whose first line (`head`'s) is not its `session_meta`.
 */
export function codexPrompts(head: string, lines: readonly string[], since = 0): SessionRead {
  const end = head.indexOf('\n');
  const meta = end < 0 ? undefined : parse(head.slice(0, end));
  const p = meta?.type === 'session_meta' ? meta.payload : undefined;
  if (!p || typeof p !== 'object') return { own: false, prompts: [] };
  if (p.originator === 'harness_relay') return { own: false, prompts: [] };
  if (p.source !== undefined && !(typeof p.source === 'string' && CODEX_TYPED_SOURCES.has(p.source))) return { own: false, prompts: [] };
  const project = typeof p.cwd === 'string' ? p.cwd : undefined;
  const id = typeof p.id === 'string' ? p.id : undefined;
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
  return { own: true, ...(id ? { id } : {}), ...(project ? { project } : {}), prompts: events.length ? events : messages };
}

const codex: OutsideReader = {
  cli: 'codex',
  folders: (env, home) => [join(env.CODEX_HOME?.trim() || join(home, '.codex'), 'sessions')],
  shared: true,
  marked: true,
  async list(root, since) {
    // Only the day folders from the day before `since` on (Codex names them by local date).
    const from = new Date(since - 86_400_000);
    const day = (y: number, m: number, d: number) => y * 10_000 + m * 100 + d;
    const first = since > 0 ? day(from.getFullYear(), from.getMonth() + 1, from.getDate()) : 0;
    const days = (await dirsBelow(root, 3)).filter((dir) => {
      const m = /(\d{4})[\\/](\d{2})[\\/](\d{2})$/.exec(dir);
      return m && day(Number(m[1]), Number(m[2]), Number(m[3])) >= first;
    });
    const files = await filesSince(days, since, (n) => n.startsWith('rollout-') && n.endsWith('.jsonl'));
    return files.map((f) => ({
      cli: 'codex' as const,
      at: f.at,
      async read(after) {
        const parts = await readParts(f.path);
        if (!parts) return { own: false, prompts: [] };
        return codexPrompts(parts.head, tailLines(parts.tail, parts.whole), after);
      },
    }));
  },
};

/** Every CLI whose sessions outside Harness Relay can be read. */
export const READERS: readonly OutsideReader[] = [claude, codex];

// --- Reading ---------------------------------------------------------------------------------------------

/**
 * Where each CLI keeps its sessions for the user running the server, and whether each place is there (a
 * folder, or a file such as a database; never through a link). Settings shows it with every view.
 */
export function outsideFolders(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
  platform: NodeJS.Platform = process.platform,
  readers: readonly OutsideReader[] = READERS,
): OutsideFolder[] {
  const there = (path: string) => {
    try {
      const st = lstatSync(path);
      return st.isDirectory() || st.isFile();
    } catch {
      return false;
    }
  };
  return readers.flatMap((r) => r.folders(env, home, platform).map((path) => ({ cli: r.cli, path, found: there(path) })));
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

/** Whether a session is one of Harness Relay's runs, as far as `relay` and the reader can tell. */
function relayRan(r: OutsideReader, c: Candidate, read: SessionRead, relay: RelayRuns | undefined): boolean {
  if (!relay) return false;
  if (read.id && relay.ran(r.cli, read.id)) return true;
  // Older than the list, of a CLI that marks nothing whose runs share the user's folder: cannot be told apart.
  return r.shared && !r.marked && (read.started ?? c.at) < relay.since;
}

/**
 * The user's own sessions with the CLIs (`folders`) that changed since `since`, the latest first, each
 * with the prompts typed since then (the latest kept when they are too long), within `limits`; without the
 * sessions Harness Relay ran (`relay`).
 */
export async function readOutside(
  folders: readonly OutsideFolder[],
  since: number,
  limits: OutsideLimits,
  relay?: RelayRuns,
  signal?: AbortSignal,
  readers: readonly OutsideReader[] = READERS,
): Promise<OutsideSession[]> {
  const found: { reader: OutsideReader; c: Candidate }[] = [];
  for (const f of folders) {
    const reader = readers.find((r) => r.cli === f.cli);
    if (!reader || !f.found) continue;
    const listed = await reader.list(f.path, since).catch(() => [] as Candidate[]);
    for (const c of listed.slice(0, CANDIDATES)) found.push({ reader, c });
  }
  found.sort((a, b) => b.c.at - a.c.at);
  const out: OutsideSession[] = [];
  let room = limits.total;
  for (const { reader, c } of found) {
    if (out.length >= limits.sessions || room <= 0 || signal?.aborted) break;
    const read = await c.read(since).catch((): SessionRead => ({ own: false, prompts: [] }));
    if (!read.own || !read.prompts.length || relayRan(reader, c, read, relay)) continue;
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
    out.push({ cli: c.cli, ...(read.project ? { project: read.project } : {}), at: c.at, prompts: kept });
  }
  return out;
}
