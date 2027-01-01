import type { ChildProcess } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readlinkSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  type Stats,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import {
  endpointEffort,
  GATEWAY_SERVER_NAME,
  PROVIDER_LABEL,
  type NativeOnPart,
  type NativePart,
  type Permission,
  type TokenLimits,
} from '../../shared/types';
import { isPolicyRerouteReason } from '../../shared/policyHandoff';
import { endpointKeyEnv, endpointRunModel, ENDPOINT_KEY_ENV } from '../backends';
import { outputReserve, runLimits } from '../contextWindow';
import { isPublishCommand } from '../commands';
import { allowReadOnlyCommand } from '../readOnlyCommand';
import { applyAgentTelemetryEnv } from '../telemetry';
import { runProcess, tail } from '../process';
import { commandPaths, isOutsideRel, patternPath, agentProtectedReads, realPath, relayTmpDir } from '../protect';
import {
  JsonRpcConnection,
  RpcError,
  acpContentText as contentText,
  acpMcpServers,
  acpPrompt,
  answerPermission,
  AcpEndedCalls,
  askUnlessEnded,
  endedAnswer,
} from './acp';
import { extractContentMedia, extractToolMedia } from './media';
import {
  AgentRunError,
  turnTimeoutMs,
  clip,
  summarizeInput,
  tailText,
  webSearchDetail,
  type AgentEvent,
  type AgentRunner,
  type ApprovalRequest,
  type McpServerSpec,
  type RunEndpoint,
  type RunOptions,
  type RunResult,
  type SteerTurn,
} from './types';
import { t } from '../i18n';

/*
 * Grok runs as an ACP agent (`grok agent stdio`: JSON-RPC over stdin/stdout), not headless `grok -p`.
 *
 * Headless grok cannot ask for approval: a tool call that would prompt is reported as "User
 * cancelled" and the whole turn ends (`stopReason: "cancelled"`), so one refused command cut a
 * reply off mid-way. Over ACP the permission request comes to us instead, and rejecting it with a
 * `followup_message` hands our reason to the model, which then carries on with the turn.
 *
 * - read-only: grok asks; web fetch runs, anything else goes to the user (or is refused when the
 *   conversation does not ask). Grok still runs its built-in read-only tools and commands without
 *   asking (and bare `mkdir` / `touch`).
 * - edit: grok asks; everything runs except publishing (git push, npm publish…), which goes to
 *   the user.
 * - Both run inside the `workspace` sandbox: the kernel confines writes, Grok's own tools included,
 *   to the working directory, `~/.grok` and the temp dirs (on macOS it cannot block the network).
 * - full: always-approve; no profile is set (one the user set for Grok, if any, still applies).
 *
 * The session's mode is set explicitly (`_meta.yoloMode`) so a user-level
 * `[ui] permission_mode = "always-approve"` in ~/.grok/config.toml cannot widen read-only or edit.
 */

/**
 * The custom sandbox profile Harness Relay keeps in Grok's `sandbox.toml`, for read-only and edit:
 * `workspace` plus a kernel `deny` for the protected paths (`protectedReads()`: the browsers'
 * folders, Harness Relay's database). A custom profile Grok cannot apply makes it refuse to start,
 * where a built-in one might run without a sandbox.
 * - Read-only uses it too, and keeps the project's files to what the user allows: Grok's `read-only`
 *   and `strict` profiles refuse to start on some machines (e.g. a symlinked /var/run/docker.sock),
 *   and a profile cannot be lifted once applied, so a write the user allowed would fail under them.
 * - One profile for both also lets a session resume after the permission changes between them
 *   (Grok refuses to resume a session under a different profile).
 * - A project's own `.grok/sandbox.toml` cannot redefine it: the user's file wins.
 */
export const GROK_PROFILE = 'harness-relay';

/**
 * The profile per permission (`GROK_SANDBOX`): none with full access; on Windows, where Grok has no
 * sandbox, `workspace` as before. Hash the extra writable directories and any run-specific denied
 * paths into its name. Concurrent runs write into the same `sandbox.toml`, and each CLI must
 * keep its own rules for the lifetime of the process.
 */
export function grokSandboxProfile(
  permission: Permission,
  platform: NodeJS.Platform = process.platform,
  readWrite: readonly string[] = [],
  protectedPaths: readonly string[] = [],
): string | undefined {
  if (permission === 'full') return undefined;
  if (platform === 'win32') return 'workspace';
  if (!readWrite.length && !protectedPaths.length) return GROK_PROFILE;
  return `${GROK_PROFILE}-${createHash('sha256')
    .update(JSON.stringify(protectedPaths.length ? [[...readWrite].sort(), [...protectedPaths].sort()] : [...readWrite].sort()))
    .digest('hex')
    .slice(0, 12)}`;
}

/** A profile Harness Relay writes into `sandbox.toml` (`GROK_PROFILE`, or one of a run's own folders). */
export function isRelayProfile(name: string | undefined): name is string {
  return name === GROK_PROFILE || (name !== undefined && RELAY_PROFILE_NAME.test(name));
}

const RELAY_PROFILE_NAME = /^harness-relay-[0-9a-f]{12}$/;

/** The other folders a run may write (`addDirs`), each also by its real path (macOS's /tmp is /private/tmp). */
export function grokReadWrite(addDirs: readonly string[] = []): string[] {
  return [...new Set(addDirs.flatMap((d) => [d, realPath(d)]))];
}

/**
 * How many profiles of runs' own folders `sandbox.toml` keeps: the earliest written go first, but
 * never one a turn now running uses (so there may be more while that many run at once).
 */
export const MAX_FOLDER_PROFILES = 32;

/** The profiles turns now running use, and how many use each. */
const profilesInUse = new Map<string, number>();

/** Marks a profile as used by a turn until the function it returns is called. */
export function holdGrokProfile(name: string): () => void {
  profilesInUse.set(name, (profilesInUse.get(name) ?? 0) + 1);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    const n = (profilesInUse.get(name) ?? 1) - 1;
    if (n > 0) profilesInUse.set(name, n);
    else profilesInUse.delete(name);
  };
}

/** The profiles turns now running use (`holdGrokProfile`). */
export function grokProfilesInUse(): ReadonlySet<string> {
  return new Set(profilesInUse.keys());
}

const PROFILE_BEGIN = '# >>> harness-relay: written by Harness Relay before each run; changes here are replaced';
const PROFILE_END = '# <<< harness-relay';

/**
 * Grok's programs in its own folder (`bin`, `downloads`), which its `workspace` sandbox would let its
 * commands write: a changed one would run outside any sandbox the next time Grok starts. On macOS
 * they are denied to its sandbox (Grok runs from memory once started), with the folder of the program
 * Harness Relay starts (`bins`, from `commandPaths`); those that exist (a sandbox may refuse to start
 * for a path that does not), each also by its real path. Not on Linux, where Grok starts its sandbox
 * by running its program again through bubblewrap, so that a denied program cannot start at all
 * (seen with grok 1.0.77): there `guardGrokProgram` checks it around each turn instead.
 */
export function grokPrograms(home: string, bins: readonly string[] = [], platform: NodeJS.Platform = process.platform): string[] {
  if (platform === 'linux') return [];
  const paths = [join(home, 'bin'), join(home, 'downloads'), ...bins.map((bin) => dirname(bin))].filter((p) => existsSync(p));
  return [...new Set(paths.flatMap((p) => [p, realPath(p)]))];
}

/** Grok's program as Harness Relay trusts it: the links in `bin`, and the program file with a copy kept. */
interface GrokProgram {
  links: Map<string, string>;
  file?: { path: string; print: string; mode: number; copy: string };
}

/** What tells a changed file: its size, times and inode (no need to read 100 MB each turn). */
function filePrint(st: Stats): string {
  return `${st.size}:${st.mtimeMs}:${st.ctimeMs}:${st.ino}`;
}

/**
 * Reads Grok's program: each link in `<home>/bin`, and the program Harness Relay starts (`bins`)
 * when it is in Grok's home (the sandbox cannot write elsewhere), copied once into Harness Relay's
 * own temporary folder (`relayTmpDir`, which no sandbox may reach) to be put back from.
 */
export function readGrokProgram(home: string, bins: readonly string[], keep = join(relayTmpDir(), 'grok-programs')): GrokProgram {
  const links = new Map<string, string>();
  const binDir = join(home, 'bin');
  for (const name of existsSync(binDir) ? readdirSync(binDir) : []) {
    const path = join(binDir, name);
    if (lstatSync(path).isSymbolicLink()) links.set(path, readlinkSync(path));
  }
  const inHome = (p: string) => p === realPath(home) || p.startsWith(`${realPath(home)}/`);
  const real = bins.map((b) => realPath(b)).find((p) => inHome(p) && existsSync(p) && statSync(p).isFile());
  if (!real) return { links };
  const st = statSync(real);
  const print = filePrint(st);
  mkdirSync(keep, { recursive: true, mode: 0o700 });
  const copy = join(keep, createHash('sha256').update(`${real}\0${print}`).digest('hex').slice(0, 24));
  if (!existsSync(copy)) {
    const temp = `${copy}.${randomBytes(4).toString('hex')}.tmp`;
    copyFileSync(real, temp, constants.COPYFILE_EXCL);
    renameSync(temp, copy);
  }
  return { links, file: { path: real, print, mode: st.mode & 0o7777, copy } };
}

/**
 * Puts Grok's program back as `trusted` found it: a changed link made again, a changed program file
 * moved aside (`<name>.changed-<time>`) and copied back from the kept copy. Names what changed.
 */
export function restoreGrokProgram(trusted: GrokProgram, now = Date.now()): string[] {
  const changed: string[] = [];
  for (const [path, target] of trusted.links) {
    let same = false;
    try {
      same = lstatSync(path).isSymbolicLink() && readlinkSync(path) === target;
    } catch {
      same = false;
    }
    if (same) continue;
    changed.push(`bin/${basename(path)}`);
    try {
      if (existsSync(path) || isLink(path)) renameSync(path, asideName(path, now));
      const temp = `${path}.relay-${randomBytes(6).toString('hex')}.tmp`;
      symlinkSync(target, temp);
      renameSync(temp, path);
    } catch (err) {
      console.error(`[grok] could not put back ${path}:`, (err as Error).message);
    }
  }
  const f = trusted.file;
  if (f) {
    let print = '';
    try {
      const st = lstatSync(f.path);
      print = st.isFile() ? filePrint(st) : 'not a file';
    } catch {
      print = 'gone';
    }
    if (print !== f.print) {
      changed.push(basename(f.path));
      try {
        if (print !== 'gone') renameSync(f.path, asideName(f.path, now));
        const temp = `${f.path}.relay-${randomBytes(6).toString('hex')}.tmp`;
        copyFileSync(f.copy, temp, constants.COPYFILE_EXCL);
        chmodSync(temp, f.mode);
        renameSync(temp, f.path);
        // Its times are new now: what is trusted is the file as put back.
        f.print = filePrint(statSync(f.path));
      } catch (err) {
        console.error(`[grok] could not put back ${f.path}:`, (err as Error).message);
      }
    }
  }
  return changed;
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Each Grok home's program as trusted while sandboxed turns of it run (Linux). */
const programGuards = new Map<string, { trusted: GrokProgram; turns: number }>();

/**
 * Guards Grok's program around one sandboxed turn on Linux (`grokPrograms` says why it is not
 * denied there). With no turn of that Grok home running, the program as it is now is trusted (a
 * change between turns, such as `grok update`, is the user's); while turns run, a changed program is
 * put back before another turn starts it, and after each turn. Returns what to call once the turn
 * is over: what was put back.
 */
export function guardGrokProgram(home: string, bins: readonly string[], keep?: string): () => string[] {
  const key = realPath(home);
  let guard = programGuards.get(key);
  const found: string[] = guard ? restoreGrokProgram(guard.trusted) : [];
  if (!guard) {
    guard = { trusted: readGrokProgram(home, bins, keep), turns: 0 };
    programGuards.set(key, guard);
  }
  const g = guard;
  g.turns++;
  let over = false;
  return () => {
    if (over) return [];
    over = true;
    found.push(...restoreGrokProgram(g.trusted));
    if (--g.turns === 0) programGuards.delete(key);
    return [...new Set(found)];
  };
}

/**
 * Grok's settings in its own folder that decide what it runs and how (its sandbox profiles, MCP
 * servers, hooks, trust, the managed and required settings). Its sandbox lets its commands write
 * them, and Grok reads them after its sandbox is on, so they cannot be denied: they are checked
 * around each turn instead (`guardGrokSettings`).
 */
export const GROK_SETTINGS = [
  'sandbox.toml',
  'config.toml',
  'managed_config.toml',
  'requirements.toml',
  'trusted_folders.toml',
  'permission.toml',
  'hooks-paths',
];

/** Grok's skills, which are reported when a turn changed them (not put back: they are folders). */
const GROK_SKILLS = 'skills';

/**
 * One of Grok's settings as it was, by its name in Grok's home (a link is not followed to decide
 * what it is): none, a file (its content and mode), a link (where it leads, the real path of that and
 * what it reads there: null when no file is there) or something else, such as a folder or a file it
 * cannot read (taken by its type only).
 */
type GrokEntry =
  | { kind: 'none' }
  | { kind: 'file'; content: Buffer; mode: number }
  | { kind: 'link'; target: string; real: string; content: Buffer | null }
  | { kind: 'other'; type: number };

/** The type of a setting that could not be read. */
const UNREADABLE = -1;

/** What `snapshotGrokSettings` keeps: each setting as it was, and a fingerprint of the skills. */
export interface GrokSettingsSnapshot {
  home: string;
  entries: Map<string, GrokEntry>;
  skills: string;
}

/** Sizes, times and names of what a folder holds, as a fingerprint of it (empty when it is not there). */
function folderFingerprint(dir: string): string {
  const out: string[] = [];
  const walk = (d: string, depth: number) => {
    let names: string[];
    try {
      names = readdirSync(d).sort();
    } catch {
      return;
    }
    for (const name of names) {
      const path = join(d, name);
      try {
        const st = lstatSync(path);
        out.push(`${path} ${st.size} ${st.mtimeMs} ${st.mode}`);
        if (st.isDirectory() && depth < 6) walk(path, depth + 1);
      } catch {
        out.push(`${path} ?`);
      }
    }
  };
  walk(dir, 0);
  return out.join('\n');
}

/** Default byte cap when reading Grok's settings files so a bloated or special file cannot OOM or hang the server. */
const GROK_SETTING_MAX = 4 << 20;

/** Whether `target` (canonicalized) stays inside `home` (canonicalized). */
function withinGrokHome(home: string, target: string): boolean {
  const realHome = realPath(home);
  const realTarget = realPath(target);
  const rel = relative(realHome, realTarget);
  return rel !== '' && !isOutsideRel(rel);
}

/**
 * Reads a regular file synchronously with `O_NONBLOCK` (and `O_NOFOLLOW` when `noFollow`), checking
 * `fstatSync().isFile()` and size bounds so a FIFO or multi-GB file planted in `GROK_HOME` can
 * never hang the event loop or OOM the server.
 */
function readGrokRegularSync(
  path: string,
  expect: { size?: number; max?: number },
  noFollow: boolean,
): { content: Buffer; mode: number } | undefined {
  const max = expect.max ?? GROK_SETTING_MAX;
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | (noFollow ? (constants.O_NOFOLLOW ?? 0) : 0) | (constants.O_NONBLOCK ?? 0));
  } catch {
    return undefined;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return undefined;
    if (expect.size !== undefined && st.size !== expect.size) return undefined;
    if (st.size > max) return undefined;
    const out = Buffer.allocUnsafe(st.size);
    let off = 0;
    while (off < st.size) {
      const n = readSync(fd, out, off, st.size - off, null);
      if (n === 0) break;
      off += n;
    }
    const content = off === st.size ? out : out.subarray(0, off);
    if (expect.size !== undefined && content.length !== expect.size) return undefined;
    return { content, mode: st.mode & 0o7777 };
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
  }
}

/**
 * Resolves where to write a Grok setting in `home`: a symlink whose canonical target stays inside
 * `home` stays a symlink (its target is written); a symlink pointing outside `home` is NEVER
 * followed (its own path in `home` is replaced so a sandboxed command cannot redirect unsandboxed
 * server writes to host dotfiles or protected files).
 */
function grokWriteTarget(home: string, path: string): { file: string; followedLink: boolean } {
  try {
    const st = lstatSync(path);
    if (st.isSymbolicLink()) {
      const target = realpathSync(path);
      if (withinGrokHome(home, target) && statSync(target).isFile()) return { file: target, followedLink: true };
      return { file: path, followedLink: false };
    }
  } catch {
    /* missing or dangling link: replace at path */
  }
  return { file: path, followedLink: false };
}

/**
 * A setting as it is now. A file of a size other than `size`, or over `max` bytes, is not read: it is
 * then undefined (a link's, too), since it has changed. A symlink pointing outside `home` never has
 * its target bytes read or restored (closing the server-side exfiltration/overwrite channel if an
 * agent planted a link to a protected file).
 */
function grokEntry(path: string, expect: { size?: number; max?: number } = {}, home?: string): GrokEntry | undefined {
  let st: Stats;
  try {
    st = lstatSync(path);
  } catch {
    return { kind: 'none' };
  }
  if (st.isSymbolicLink()) {
    const target = readlinkSync(path);
    const real = realPath(path);
    if (home && !withinGrokHome(home, real)) {
      return { kind: 'link', target, real, content: null };
    }
    let targetStat: Stats | undefined;
    try {
      targetStat = statSync(path);
    } catch {
      // leads nowhere
    }
    if (!targetStat?.isFile()) return { kind: 'link', target, real, content: null };
    const read = readGrokRegularSync(path, expect, false);
    if (!read) return undefined;
    return { kind: 'link', target, real, content: read.content };
  }
  if (!st.isFile()) return { kind: 'other', type: st.mode & constants.S_IFMT };
  const read = readGrokRegularSync(path, expect, true);
  if (!read) return undefined;
  return { kind: 'file', content: read.content, mode: read.mode };
}

/**
 * `sandbox.toml` without the content of Harness Relay's own block, which each run writes again
 * (`withGrokProfile`). The blocks of runs' own folders count like the user's profiles: Harness Relay's
 * own writes of them reach the snapshot of the turns running (`guardGrokSettings`), anything else in
 * them is a change.
 */
function outsideProfile(name: string, content: Buffer | null): string | null {
  if (content === null) return null;
  const text = content.toString('latin1');
  if (name !== 'sandbox.toml') return text;
  const start = text.indexOf(PROFILE_BEGIN);
  const end = start < 0 ? -1 : text.indexOf(PROFILE_END, start);
  return end < 0 ? text : text.slice(0, start) + PROFILE_BEGIN + text.slice(end);
}

/** Whether a setting is as it was (for `sandbox.toml`, outside Harness Relay's block). */
function sameEntry(name: string, before: GrokEntry, path: string, home?: string): boolean {
  const content = before.kind === 'file' || before.kind === 'link' ? before.content : null;
  // Harness Relay's own block may change its size by a little; other files are read only when their size is the same.
  const expect = content === null ? { max: 0 } : name === 'sandbox.toml' ? { max: content.length + (1 << 20) } : { size: content.length };
  let now: GrokEntry | undefined;
  try {
    now = grokEntry(path, expect, home);
  } catch {
    return before.kind === 'other' && before.type === UNREADABLE;
  }
  // An empty file is no setting, as none is: Grok's sandbox makes its settings files, empty, when
  // they are not there (seen with grok 1.0.77), and they must not count as changed.
  const empty = (e: GrokEntry) => e.kind === 'none' || (e.kind === 'file' && e.content.length === 0);
  if (now && empty(now) && empty(before)) return true;
  if (!now || now.kind !== before.kind) return false;
  if (now.kind === 'none') return true;
  if (now.kind === 'other') return before.kind === 'other' && now.type === before.type;
  if (now.kind === 'link' && before.kind === 'link' && now.target !== before.target) return false;
  return outsideProfile(name, now.content) === outsideProfile(name, content);
}

/** Writes a file whole beside it and renames it into place: whatever is at `path` (a link too) is replaced, not followed. */
function replaceFile(path: string, content: Buffer, mode = 0o600): void {
  const temp = `${path}.relay-${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(temp, content, { flag: 'wx', mode });
  try {
    chmodSync(temp, mode);
    renameSync(temp, path);
  } catch (err) {
    rmSync(temp, { force: true });
    throw err;
  }
}

/** A name beside `path` that is free now, for the changed setting. */
function asideName(path: string, now: number): string {
  const name = `${path}.changed-${now}`;
  try {
    lstatSync(name);
  } catch {
    return name;
  }
  return `${name}-${randomBytes(4).toString('hex')}`;
}

/** One of Grok's settings as it is now, by its name in Grok's home (a link as a link). */
function settingNow(home: string, name: string): GrokEntry {
  let entry: GrokEntry | undefined;
  try {
    entry = grokEntry(join(home, name), {}, home);
  } catch {
    entry = undefined;
  }
  return entry ?? { kind: 'other', type: UNREADABLE };
}

/** Reads Grok's settings, each by its name in Grok's home (a link as a link). */
export function snapshotGrokSettings(home: string): GrokSettingsSnapshot {
  const entries = new Map<string, GrokEntry>();
  for (const name of GROK_SETTINGS) entries.set(name, settingNow(home, name));
  return { home, entries, skills: folderFingerprint(join(home, GROK_SKILLS)) };
}

/**
 * Puts back each of Grok's settings that is not as `before` found it: what is there now is moved
 * aside (`<name>.changed-<time>`, for the user to look at; renamed, so nothing is followed or read),
 * and what was there is written again beside it and renamed into place (a link made again, and what
 * it led to written again when that changed). Names what changed, the skills too. Never throws: a
 * setting it cannot put back is still named.
 */
export function restoreGrokSettings(before: GrokSettingsSnapshot, home = before.home, now = Date.now()): string[] {
  const changed: string[] = [];
  for (const [name, was] of before.entries) {
    const path = join(home, name);
    try {
      if (sameEntry(name, was, path, home)) continue;
    } catch {
      // unreadable now: put back below
    }
    changed.push(name);
    try {
      const current = (() => {
        try {
          return lstatSync(path);
        } catch {
          return undefined;
        }
      })();
      // Only the file a link (inside GROK_HOME) leads to changed: keep a bounded copy of it, and write it as it was.
      if (was.kind === 'link' && current?.isSymbolicLink() && readlinkSync(path) === was.target) {
        if (was.content && withinGrokHome(home, was.real)) {
          try {
            const changedCopy = readGrokRegularSync(path, { max: GROK_SETTING_MAX }, false);
            if (changedCopy) writeFileSync(asideName(path, now), changedCopy.content, { flag: 'wx', mode: 0o600 });
          } catch {
            // not kept
          }
          replaceFile(was.real, was.content);
        }
        continue;
      }
      if (was.kind === 'other') continue; // a folder or the like: named, not put back
      if (current) renameSync(path, asideName(path, now));
      if (was.kind === 'file') replaceFile(path, was.content, was.mode);
      else if (was.kind === 'link') {
        const temp = `${path}.relay-${randomBytes(6).toString('hex')}.tmp`;
        symlinkSync(was.target, temp);
        renameSync(temp, path);
        if (was.content && withinGrokHome(home, was.real) && !sameEntry(name, was, path, home)) {
          replaceFile(was.real, was.content);
        }
      }
    } catch (err) {
      console.error(`[grok] could not put back ${path}:`, (err as Error).message);
    }
  }
  if (folderFingerprint(join(home, GROK_SKILLS)) !== before.skills) changed.push(GROK_SKILLS);
  return changed;
}

/**
 * Harness Relay itself writes one of Grok's settings (its trust store, when the user trusts a folder).
 * With sandboxed turns running, what their commands changed is put back first (and named when they
 * end), so `write` starts from the settings as those turns found them; they then take what `write`
 * returns it wrote (null: none, else a file only its owner reads), not what is there afterwards,
 * which a command may have changed again.
 */
export function writeGrokSetting(home: string, name: string, write: () => string | null): void {
  const guard = grokGuards.get(realPath(home));
  if (guard) guard.found.push(...restoreGrokSettings(guard.snapshot, home));
  const content = write();
  guard?.snapshot.entries.set(name, content === null ? { kind: 'none' } : { kind: 'file', content: Buffer.from(content), mode: 0o600 });
}

/** The settings each Grok home had before the first of its sandboxed turns now running started. */
const grokGuards = new Map<string, { snapshot: GrokSettingsSnapshot; turns: number; found: string[] }>();

/** The settings Harness Relay writes before a turn: its profile, and the models of the user's own endpoints. */
const GROK_OWN = ['sandbox.toml', 'config.toml'] as const;

/**
 * Tells the guard what Harness Relay wrote of its own settings before a turn: the file's name in Grok's
 * home and the text written (undefined: it was as it should be, and nothing was written).
 */
export type GrokOwnWrite = (name: (typeof GROK_OWN)[number], text: string | undefined) => void;

/**
 * Writes what Harness Relay keeps in Grok's settings before a turn (`write`). With sandboxed turns of
 * this home running, what their commands changed is put back first (and named when they end), and
 * those turns then take what `write` says it wrote (`wrote`, as it writes each, so also what it wrote
 * before it failed part way): one it changed (the endpoints' models, after the user changed their
 * endpoints; another conversation's folder profile) is not taken for a command's change. What is
 * there afterwards is not read: a command may have changed it meanwhile. A setting that had to be
 * put back and still is not as it was stays out, so a failure to put it back is not taken either.
 */
function writeGrokOwn(home: string, write: (wrote: GrokOwnWrite) => void): void {
  const guard = grokGuards.get(realPath(home));
  const putBack = guard ? restoreGrokSettings(guard.snapshot, home) : [];
  guard?.found.push(...putBack);
  // A setting still not as the snapshot has it could not be put back: it stays out of the snapshot.
  const stuck = guard
    ? GROK_OWN.filter((name) => {
        const was = guard.snapshot.entries.get(name);
        try {
          return was !== undefined && !sameEntry(name, was, join(home, name), home);
        } catch {
          return true;
        }
      })
    : [];
  write((name, text) => {
    if (!guard || text === undefined || stuck.includes(name)) return;
    const was = guard.snapshot.entries.get(name);
    const content = Buffer.from(text);
    // A link to a file stays one: that file was written. A link that led nowhere was replaced by a
    // file (the writers follow a link only to a file that is there).
    const toFile = was?.kind === 'link' && was.content !== null;
    guard.snapshot.entries.set(
      name,
      toFile ? { ...was, content } : { kind: 'file', content, mode: was?.kind === 'file' ? was.mode : 0o600 },
    );
  });
}

/**
 * Guards Grok's settings around one sandboxed turn; `write` writes what Harness Relay itself keeps
 * there for the turn (its profile, the endpoints' models), and says what it wrote (`GrokOwnWrite`).
 * Turns of the same Grok home at the same time share what the settings were before the first of
 * them: so a turn starting while another runs neither takes a change that one's commands made for
 * the settings as they were (it is put back first), nor puts it back afterwards; what `write` wrote
 * then (another conversation's profile) becomes part of what they were. Returns what to call once the
 * turn is over: the settings changed during it, which it has put back (`restoreGrokSettings`).
 */
export function guardGrokSettings(home: string, write: (wrote: GrokOwnWrite) => void = () => undefined): () => string[] {
  const key = realPath(home);
  writeGrokOwn(home, write);
  let guard = grokGuards.get(key);
  if (!guard) {
    guard = { snapshot: snapshotGrokSettings(home), turns: 0, found: [] };
    grokGuards.set(key, guard);
  }
  const g = guard;
  const start = g.found.length;
  g.turns++;
  let over = false;
  return () => {
    if (over) return [];
    over = true;
    g.found.push(...restoreGrokSettings(g.snapshot, home));
    const changed = [...new Set(g.found.slice(start))];
    if (--g.turns === 0) grokGuards.delete(key);
    return changed;
  };
}

/** The marker lines around the block that defines one of Harness Relay's profiles in `sandbox.toml`. */
function profileMarkers(name: string): { begin: string; end: string } {
  if (name === GROK_PROFILE) return { begin: PROFILE_BEGIN, end: PROFILE_END };
  return { begin: `# >>> ${name}: written by Harness Relay before each run; changes here are replaced`, end: `# <<< ${name}` };
}

/** Grok's settings file that holds the sandbox profiles. */
const GROK_SANDBOX_FILE = 'sandbox.toml';

/** The blocks of the profiles of runs' own folders, each whole, with the line break after it. */
const FOLDER_BLOCKS = /^# >>> (harness-relay-[0-9a-f]{12}): written by Harness Relay[^\n]*\n[\s\S]*?^# <<< \1$\n?/gm;

/**
 * The block of `sandbox.toml` that defines the profile (`name`; `readWrite`: the folders a run's own
 * profile may also write). A JSON string is a TOML basic string, once DEL, which JSON leaves as it is
 * and TOML does not allow there, is escaped too.
 */
export function grokProfileBlock(deny: readonly string[], readWrite: readonly string[] = [], name = GROK_PROFILE): string {
  const toml = (path: string) => JSON.stringify(path).replace(/\u007f/g, '\\u007F');
  const { begin, end } = profileMarkers(name);
  return [
    begin,
    `[profiles.${name}]`,
    'extends = "workspace"',
    ...(readWrite.length ? [`read_write = [${readWrite.map(toml).join(', ')}]`] : []),
    `deny = [${deny.map(toml).join(', ')}]`,
    end,
  ].join('\n');
}

/**
 * `sandbox.toml` with the profile's block (`name`) in place of the one there was, or after the user's
 * own profiles and Harness Relay's others. Beyond `MAX_FOLDER_PROFILES` profiles of runs' own folders,
 * the earliest written go, but not those in `keep` (in use).
 */
export function withGrokProfile(existing: string, block: string, name = GROK_PROFILE, keep: ReadonlySet<string> = new Set()): string {
  const { begin, end: endMarker } = profileMarkers(name);
  const start = existing.indexOf(begin);
  const end = start < 0 ? -1 : existing.indexOf(endMarker, start);
  if (end >= 0) return existing.slice(0, start) + block + existing.slice(end + endMarker.length);
  const before = existing.trimEnd();
  const next = `${before ? `${before}\n\n` : ''}${block}\n`;
  if (name === GROK_PROFILE) return next;
  const blocks = [...next.matchAll(FOLDER_BLOCKS)].filter((m) => m[1] !== name);
  const spare = blocks.filter((m) => !keep.has(m[1]!));
  const drop = new Set(spare.slice(0, Math.max(0, blocks.length + 1 - MAX_FOLDER_PROFILES)).map((m) => m.index));
  if (!drop.size) return next;
  return next.replace(FOLDER_BLOCKS, (whole, _name, index: number) => (drop.has(index) ? '' : whole));
}

/** Grok's home: the CLIs' own folder for it when Harness Relay gives it one, else ~/.grok. */
export function grokHome(env: NodeJS.ProcessEnv): string {
  return env.GROK_HOME || join(homedir(), '.grok');
}

export const GROK_CLI_CHAT_PROXY_UPSTREAM = 'https://cli-chat-proxy.grok.com/v1';
export const GROK_XAI_API_UPSTREAM = 'https://api.x.ai/v1';

/**
 * Which first-party Grok upstreams (`GROK_CLI_CHAT_PROXY_BASE_URL` for `grok login` OAuth sessions,
 * `GROK_XAI_API_BASE_URL` for `XAI_API_KEY` sessions) are eligible to route through the loopback
 * cost proxy without overriding any user-configured custom URL in env or `<GROK_HOME>/config.toml`.
 * Fails closed if `config.toml` exists but cannot be safely verified as a bounded regular file.
 */
export function grokFirstPartyProxyTargets(env: NodeJS.ProcessEnv, homeDir?: string): { cliChatProxy: boolean; xaiApi: boolean } {
  if (env.GROK_MODELS_BASE_URL?.trim()) return { cliChatProxy: false, xaiApi: false };
  const envCli = env.GROK_CLI_CHAT_PROXY_BASE_URL?.trim();
  const envXai = env.GROK_XAI_API_BASE_URL?.trim();
  const envXaiAlt = env.XAI_API_BASE_URL?.trim();
  let cliChatProxy = !envCli || envCli.replace(/\/+$/, '') === GROK_CLI_CHAT_PROXY_UPSTREAM;
  let xaiApi =
    (!envXai || envXai.replace(/\/+$/, '') === GROK_XAI_API_UPSTREAM) &&
    (!envXaiAlt || envXaiAlt.replace(/\/+$/, '') === GROK_XAI_API_UPSTREAM);

  const cfgPath = join(homeDir ?? grokHome(env), 'config.toml');
  let exists = false;
  try {
    lstatSync(cfgPath);
    exists = true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return { cliChatProxy: false, xaiApi: false };
  }
  if (exists) {
    const read = readGrokRegularSync(cfgPath, { max: 262_144 }, false);
    if (!read) return { cliChatProxy: false, xaiApi: false };
    const normPath = (raw: string) =>
      raw
        .split('.')
        .map((s) => s.trim().replace(/^(['"])(.*)\1$/, '$2'))
        .filter(Boolean)
        .join('.');
    const parseStr = (raw: string): string | undefined => {
      const t = raw.trim();
      if (t.startsWith('"')) {
        const m = /^"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$/.exec(t);
        return m ? m[1]!.replace(/\\(["\\])/g, '$1') : undefined;
      }
      if (t.startsWith("'")) {
        const m = /^'([^']*)'\s*(?:#.*)?$/.exec(t);
        return m ? m[1]! : undefined;
      }
      return undefined;
    };
    const entries = new Map<string, string>();
    let section = '';
    for (const rawLine of read.content.toString('utf8').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const sec = /^\[([^\[\]]+)\]\s*(?:#.*)?$/.exec(line);
      if (sec) {
        section = normPath(sec[1]!);
        continue;
      }
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = normPath(line.slice(0, eq));
      if (!key) continue;
      const fullKey = section ? `${section}.${key}` : key;
      const rhs = line.slice(eq + 1).trim();
      const str = parseStr(rhs);
      if (str !== undefined) {
        entries.set(fullKey, str);
        continue;
      }
      const inline = /^\{([^}]*)\}\s*(?:#.*)?$/.exec(rhs);
      if (inline) {
        for (const pair of inline[1]!.split(',')) {
          const peq = pair.indexOf('=');
          if (peq <= 0) continue;
          const sk = normPath(pair.slice(0, peq));
          const sv = parseStr(pair.slice(peq + 1));
          if (sk && sv !== undefined) entries.set(`${fullKey}.${sk}`, sv);
        }
      }
    }
    if (entries.get('models_base_url')?.trim() || entries.get('endpoints.models_base_url')?.trim()) {
      return { cliChatProxy: false, xaiApi: false };
    }
    const cfgCli = entries.get('endpoints.cli_chat_proxy_base_url')?.trim();
    if (cfgCli && cfgCli.replace(/\/+$/, '') !== GROK_CLI_CHAT_PROXY_UPSTREAM) cliChatProxy = false;
    for (const k of ['endpoints.xai_api_base_url', 'endpoints.api_base_url', 'api_base_url']) {
      const cfgXai = entries.get(k)?.trim();
      if (cfgXai && cfgXai.replace(/\/+$/, '') !== GROK_XAI_API_UPSTREAM) xaiApi = false;
    }
  }

  return { cliChatProxy, xaiApi };
}

/**
 * Writes the profile (`name`, with the folders it may also write) into `<home>/sandbox.toml` when it
 * is not there as it should be (`keep`: profiles in use, which no pruning drops), and returns the file as written (nothing when it was as it should
 * be). Written beside it and renamed into place, so a Grok starting meanwhile (another agent of a
 * parallel team) reads the old file or the new one, never half of one. A `sandbox.toml` that is a
 * link (to the user's dotfiles, say) stays one: the file it leads to is written.
 */
export function writeGrokProfile(
  home: string,
  deny: readonly string[],
  readWrite: readonly string[] = [],
  name = GROK_PROFILE,
  keep: ReadonlySet<string> = new Set(),
): string | undefined {
  const path = join(home, GROK_SANDBOX_FILE);
  const { file, followedLink } = grokWriteTarget(home, path);
  const read = followedLink
    ? readGrokRegularSync(file, {}, false)
    : (() => {
        try {
          return lstatSync(file).isFile() ? readGrokRegularSync(file, {}, true) : undefined;
        } catch {
          return undefined;
        }
      })();
  const existing = read ? read.content.toString('utf8') : '';
  const next = withGrokProfile(existing, grokProfileBlock(deny, readWrite, name), name, keep);
  if (read && next === existing) return;
  mkdirSync(home, { recursive: true });
  const mode = read ? read.mode & 0o777 : 0o600;
  const temp = `${file}.${process.pid}-${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(temp, next, { flag: 'wx', mode });
  try {
    chmodSync(temp, mode);
    renameSync(temp, file);
  } catch (err) {
    rmSync(temp, { force: true });
    throw err;
  }
  return next;
}

/**
 * The id Harness Relay gives a model of the user's own endpoint in Grok's config:
 * `harness-relay/<endpoint id>/<model>`, which no model of Grok's or of the user's own config has.
 */
export const grokEndpointModelId = (endpointId: string, model: string): string => `harness-relay/${endpointId}/${model}`;

const LEGACY_MODELS_BEGIN =
  "# >>> harness-relay models: your own endpoints of Harness Relay's Settings → Model backends, written before its Grok runs; changes here are replaced";
// Keep the marker independent of the display name of the settings section.
const MODELS_BEGIN = '# >>> harness-relay models';
const MODELS_SECTION = /^# >>> harness-relay models\r?\n[\s\S]*?^# <<< harness-relay models(?=\r?$)/m;
const MODELS_NOTE = '# Your endpoints from Harness Relay Settings → Members → Model connections. Relay replaces this block.';
const MODELS_END = '# <<< harness-relay models';

/** The most tokens a Grok endpoint run keeps for one answer when Settings sets no output limit (`outputReserve()`). */
export const GROK_OUTPUT_MAX = 32_000;

/**
 * An endpoint model's `context_window` and `max_completion_tokens` in Grok's `[model."…"]` table
 * (accepted by grok 1.0.77 and later): `context_window` when known, and `max_completion_tokens` from
 * the output limit else `outputReserve()`. Empty without limits.
 */
export function grokModelLimits(l: TokenLimits | undefined): { context_window?: number; max_completion_tokens?: number } {
  if (l?.context) return { context_window: l.context, max_completion_tokens: outputReserve({ ...l, context: l.context }, GROK_OUTPUT_MAX) };
  return l?.output ? { max_completion_tokens: l.output } : {};
}

/**
 * The block of Grok's `config.toml` that defines the models of the user's own endpoints, one table each
 * (`[model."<grokEndpointModelId>"]`): its base URL and model name, Chat Completions (Grok's default
 * API, `/v1/chat/completions`), hidden from Grok's own model picker (a run still selects it), its
 * `context_window` and `max_completion_tokens` when Settings knows them, and its
 * key from `ENDPOINT_KEY_ENV`: with that variable unset Grok sends no key, never the user's Grok sign-in
 * (checked with grok 1.0.77). Empty without endpoint models.
 */
export function grokModelsBlock(endpoints: readonly RunEndpoint[]): string {
  const toml = (v: string) => JSON.stringify(v).replace(/\u007f/g, '\\u007F');
  const tables = endpoints.flatMap((e) =>
    e.models.map((model) => {
      const limits = grokModelLimits(runLimits(e, model));
      return [
        `[model.${toml(grokEndpointModelId(e.id, model))}]`,
        `model = ${toml(model)}`,
        `base_url = ${toml(e.baseUrl)}`,
        `name = ${toml(`${model} · ${e.name || e.id}`)}`,
        `env_key = ${toml(ENDPOINT_KEY_ENV)}`,
        'hidden = true',
        ...(limits.context_window ? [`context_window = ${limits.context_window}`] : []),
        ...(limits.max_completion_tokens ? [`max_completion_tokens = ${limits.max_completion_tokens}`] : []),
      ].join('\n');
    }),
  );
  return tables.length ? [MODELS_BEGIN, MODELS_NOTE, tables.join('\n\n'), MODELS_END].join('\n') : '';
}

/** A table of one of Harness Relay's models (`grokEndpointModelId`), whatever is around it. */
const OWN_MODEL_TABLE = /^\s*\[\s*model\s*\.\s*"harness-relay\/[^"]*"\s*\]\s*$/;

/**
 * `config.toml` without the tables of Harness Relay's models that are outside its block. Grok writes
 * its whole config again when it saves a setting of its own (a sign-in, say), which drops the
 * comments, the block's markers among them, and keeps the tables: left there, the block written again
 * would define each twice, and Grok refuses a config with a duplicate key (seen with grok 1.0.77 on
 * Windows, after `grok login`). A table runs to the next table or the block. No model of Grok's or
 * of the user's own has such an id.
 */
export function withoutStrayGrokModels(existing: string): string {
  const out: string[] = [];
  let inBlock = false;
  let skipping = false;
  for (const line of existing.split('\n')) {
    const text = line.replace(/\r$/, '');
    // Older files included the settings label in the opening marker itself.
    if (text === LEGACY_MODELS_BEGIN) {
      inBlock = true;
      out.push(line.replace(LEGACY_MODELS_BEGIN, MODELS_BEGIN));
      continue;
    }
    if (text === MODELS_BEGIN) inBlock = true;
    if (!inBlock) {
      if (OWN_MODEL_TABLE.test(text)) {
        skipping = true;
        continue;
      }
      if (skipping && /^\s*\[/.test(text)) skipping = false;
      if (skipping) continue;
    }
    if (text === MODELS_END) inBlock = false;
    out.push(line);
  }
  return out.join('\n');
}

/**
 * `config.toml` with the models' block in place of the one there was, or after the user's own
 * settings (TOML tables go last); `block` empty takes it out. Tables of Harness Relay's models outside
 * the block are taken out first (`withoutStrayGrokModels`).
 */
export function withGrokModels(current: string, block: string): string {
  const existing = withoutStrayGrokModels(current);
  const section = MODELS_SECTION.exec(existing);
  if (section) {
    const end = section.index + section[0].length;
    if (block) return existing.slice(0, section.index) + block + existing.slice(end);
    const before = existing.slice(0, section.index).trimEnd();
    const after = existing.slice(end).replace(/^(?:\r?\n)+/, '');
    return before && after ? `${before}\n\n${after}` : before ? `${before}\n` : after;
  }
  if (!block) return existing;
  const before = existing.trimEnd();
  return `${before ? `${before}\n\n` : ''}${block}\n`;
}

/**
 * Writes the models of the user's own endpoints into `<home>/config.toml` (`grokModelsBlock`), when
 * they are not there as they should be: `add` for a turn on one of them; without it, a block written
 * before is only kept up to date (or taken out), so Grok's config gets one only once it is used.
 * Written beside it and renamed into place with its mode, a link followed (as `writeGrokProfile`).
 * Returns the file as written (nothing when it was as it should be).
 */
export function writeGrokModels(home: string, endpoints: readonly RunEndpoint[], add: boolean): string | undefined {
  const path = join(home, 'config.toml');
  const { file, followedLink } = grokWriteTarget(home, path);
  const read = followedLink
    ? readGrokRegularSync(file, {}, false)
    : (() => {
        try {
          return lstatSync(file).isFile() ? readGrokRegularSync(file, {}, true) : undefined;
        } catch {
          return undefined;
        }
      })();
  const existing = read ? read.content.toString('utf8') : '';
  // A stray table of Harness Relay's (Grok wrote its config again) is taken out even when no block is added.
  if (!add && !MODELS_SECTION.test(existing) && withoutStrayGrokModels(existing) === existing) return;
  const next = withGrokModels(existing, grokModelsBlock(endpoints));
  if (read && next === existing) return;
  mkdirSync(home, { recursive: true });
  const mode = read ? read.mode & 0o777 : 0o600;
  const temp = `${file}.${process.pid}-${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(temp, next, { flag: 'wx', mode });
  try {
    chmodSync(temp, mode);
    renameSync(temp, file);
  } catch (err) {
    rmSync(temp, { force: true });
    throw err;
  }
  return next;
}

/** The `toolCall` of an ACP `session/request_permission`. */
export interface GrokToolCall {
  toolCallId?: string;
  kind?: string;
  title?: string;
  rawInput?: Record<string, any>;
  _meta?: Record<string, any>;
}

export type GrokDecision =
  | { allow: true }
  /** `reason` goes back to the model; `label` is shown under the tool in the chat. */
  | { allow: false; reason: string; label: string };

/** Whether a Grok tool name identifies an MCP server tool (namespaced with `:`, `/`, `.`, `__`, or `relay_…`). */
export function isGrokMcpTool(tool: string): boolean {
  const t = tool.trim();
  return Boolean(t) && (/[:/.]|__/.test(t) || t.startsWith(`${GATEWAY_SERVER_NAME}_`));
}

/** Whether to approve a tool call grok asks about under this conversation's permission. */
export function grokPermissionDecision(
  permission: Permission,
  call: GrokToolCall,
  platform: NodeJS.Platform = process.platform,
): GrokDecision {
  if (permission === 'full') return { allow: true };
  const tool = String(call._meta?.['x.ai/tool']?.name ?? '');
  const what = call.title || tool || 'this tool call';
  // Below full access, never locally auto-allow an MCP tool call: route through `requestApproval` so
  // `cliApproval` passes Harness Relay's own gateway tools while third-party MCP tools still ask.
  if (isGrokMcpTool(tool)) {
    return {
      allow: false,
      reason:
        permission === 'read-only'
          ? `Not run: this conversation is read-only (the user's Harness Relay setting), so "${what}" is not allowed. ` +
            'Do not retry it or try to work around it. Continue with read-only tools (read_file, list_dir, grep, ' +
            'read-only shell commands, web fetch/search) and describe any change you would make instead of making it.'
          : `Not run: "${what}" is an external MCP tool that requires approval below full access. ` +
            'Do not retry it or try to work around it.',
      label: permission === 'read-only' ? t().grokRefusedReadOnly : t().grokRefusedMcp,
    };
  }
  if (permission === 'read-only') {
    if (call.kind === 'fetch' || tool === 'web_fetch' || tool === 'web_search') return { allow: true };
    const command = typeof call.rawInput?.command === 'string' ? call.rawInput.command : undefined;
    if (
      (call.kind === 'execute' || call.kind === undefined) &&
      command !== undefined &&
      allowReadOnlyCommand({ command, sandboxed: true, shell: 'posix', platform })
    ) {
      return { allow: true };
    }
    return {
      allow: false,
      reason:
        `Not run: this conversation is read-only (the user's Harness Relay setting), so "${what}" is not allowed. ` +
        'Do not retry it or try to work around it. Continue with read-only tools (read_file, list_dir, grep, ' +
        'read-only shell commands, web fetch/search) and describe any change you would make instead of making it.',
      label: t().grokRefusedReadOnly,
    };
  }
  const command = typeof call.rawInput?.command === 'string' ? call.rawInput.command : '';
  if (isPublishCommand(command)) {
    return {
      allow: false,
      reason:
        `Not run: "${what}" publishes outside this machine, which this conversation's edit permission does not allow. ` +
        'Leave pushing/publishing to the user and continue with the rest of the task.',
      label: t().grokRefusedPublish,
    };
  }
  return { allow: true };
}

/** What to show the user when grok asks about a call the permission does not cover. */
export function grokApprovalRequest(call: GrokToolCall): ApprovalRequest {
  const tool = String(call._meta?.['x.ai/tool']?.name ?? '');
  const input = call.rawInput ?? {};
  const reason = typeof input.description === 'string' && input.description ? input.description : call.title;
  if (isGrokMcpTool(tool)) {
    return { kind: 'other', tool, detail: summarizeInput(input, { wholePaths: true }), reason: call.title };
  }
  if (call.kind === 'execute' || typeof input.command === 'string') {
    return { kind: 'command', detail: String(input.command ?? ''), reason };
  }
  if (call.kind === 'edit' || call.kind === 'delete' || call.kind === 'move' || /write|replace|edit/i.test(tool)) {
    return { kind: 'edit', detail: input.file_path ?? input.path ?? input.target_file, reason: call.title };
  }
  if (call.kind === 'fetch') return { kind: 'fetch', detail: input.url, reason: call.title };
  return { kind: 'other', tool: tool || call.title, detail: summarizeInput(input, { wholePaths: true }), reason: call.title };
}

/** The decision after the user declined (their note, if any, goes to the model). */
function declined(call: GrokToolCall, note?: string): GrokDecision {
  const what = call.title || String(call._meta?.['x.ai/tool']?.name ?? 'this tool call');
  return {
    allow: false,
    reason:
      `Not run: the user declined "${what}".${note ? ` Their message: ${note}` : ''} ` +
      'Do not retry it; continue without it, or explain in your reply why it is needed.',
    label: note ? `${t().approvalDeclined} ${note}` : t().approvalDeclined,
  };
}

const DONE = new Set(['completed', 'failed', 'cancelled', 'rejected']);

/**
 * What a search xAI runs on its side looked up, from the completed call's `rawOutput` (grok 1.0.77):
 * - web search: `{ id, status, action: { type: 'search', query, sources } | { type: 'open_page', url } | … }`
 * - X search: `{ call_id, id, name: 'x_keyword_search', input: '{"query":"…","limit":"3","mode":"Latest"}' }`
 */
export function grokBackendDetail(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  let input: unknown = r.input;
  if (typeof input === 'string') {
    try {
      input = JSON.parse(input);
    } catch {
      input = undefined;
    }
  }
  return webSearchDetail(r.action) ?? (input && typeof input === 'object' ? summarizeInput(input) : undefined);
}

/** The kinds of Grok's notes about its own run that the chat shows. */
const GROK_NOTES = new Set([
  'auto_compact_completed',
  'auto_compact_failed',
  'model_auto_switched',
  'auto_recovery_started',
  'auto_recovery_exhausted',
]);

/** The names Grok gives the tool that starts a subagent: `task` inside, `spawn_subagent` to the model (1.0.92's bundled docs). */
const GROK_SPAWN_TOOLS = new Set(['task', 'spawn_subagent']);

/** The id of the subagent a spawn call started, from what it answered (`subagent_id: …`, 1.0.92). */
function grokSubagentId(u: Record<string, any>): string | undefined {
  const raw = u.rawOutput;
  const id = raw && typeof raw === 'object' && typeof raw.subagent_id === 'string' ? raw.subagent_id : undefined;
  return id ?? /\bsubagent_id:\s*(\S+)/.exec(contentText(u.content) || (typeof raw === 'string' ? raw : ''))?.[1];
}

/**
 * How long Grok may stay silent, its background work done, before a turn stops waiting for the turn it
 * said it would wake for (`will_wake`) to report its end: a fallback for a signal that does not come.
 */
export const GROK_WAKE_QUIET_MS = 3 * 60_000;

/**
 * Turns ACP `session/update` payloads into AgentEvents: the turn's own session's, and its subagents'
 * sessions' (`child()`), whose calls go under the call that started the subagent. What Grok reports
 * about its subagents, background tasks and its own run comes as kinds of its own in
 * `_x.ai/session_notification` (as Grok 1.0.92's binary has them; not recorded from a run):
 * `subagent_spawned` (`subagent_id`, `child_session_id`, `subagent_type`, `model`…),
 * `subagent_finished` (`subagent_id`, `status`, `output`, `error`, `will_wake`), `task_backgrounded`
 * (`task_id`, `tool_call_id`) and `task_completed` (`task_snapshot.task_id`, `will_wake`),
 * `turn_completed`, and the notes `auto_compact_completed`, `auto_compact_failed`,
 * `model_auto_switched`, `auto_recovery_started` and `auto_recovery_exhausted`.
 */
export function createGrokUpdateHandler(emit: (e: AgentEvent) => void) {
  const open = new Set<string>();
  /** To-do updates arrive as `plan` updates too, so their tool calls are not shown as rows. */
  const hidden = new Set<string>();
  const names = new Map<string, string>();
  const kinds = new Map<string, string>();
  const childCalls = new Set<string>();
  /** Searches xAI runs on its side (web, X): what they searched for only comes with the result. */
  const backend = new Set<string>();
  const refused = new Map<string, string>();
  let inText = false;
  let lastFailure: { tool: string; reason?: string } | undefined;
  /** The calls that start a subagent: whether it runs in the background, and the subagent once known. */
  const spawns = new Map<string, { background: boolean; subagent?: string }>();
  /** Each subagent's call, and its session's. */
  const subagentCalls = new Map<string, string>();
  const childSessions = new Map<string, string>();
  /** Spawn calls that answered while their subagent works on in the background: their rows end with it. */
  const held = new Set<string>();
  /** The background work at hand (subagents' ids, `task:<id>` for tasks): the turn waits for it. */
  const running = new Set<string>();
  // Whether a turn Grok said it would wake for is still to end: a wake asked for (`wakeAt`) after the
  // last turn opened (`openedAt`) is still to come. Steps are counted in `seq`.
  let seq = 0;
  let wakeAt = -1;
  let openedAt = -1;
  let turnOpen = false;
  let lastHeard = Date.now();
  let onChange: (() => void) | undefined;
  let policyReroutedReason: string | undefined;
  const changed = () => onChange?.();

  const closeText = () => {
    if (inText) {
      inText = false;
      emit({ type: 'text_end' });
    }
  };

  const heard = () => {
    lastHeard = Date.now();
    if (!turnOpen) {
      turnOpen = true;
      openedAt = seq++;
    }
  };

  const finishTool = (id: string, u: Record<string, any>) => {
    const ok = u.status === 'completed';
    const spawn = spawns.get(id);
    if (spawn) {
      const subagent = grokSubagentId(u);
      if (subagent) link(subagent, id);
      // Started in the background, it answered at once: its row ends with the subagent.
      if (ok && spawn.background && !refused.has(id)) {
        held.add(id);
        return;
      }
    }
    open.delete(id);
    const text = contentText(u.content);
    let error: string | undefined;
    if (!ok) {
      lastFailure = { tool: names.get(id) ?? 'tool', reason: text };
      error = refused.get(id) ?? text;
    }
    const output = ok && text ? tailText(text) : undefined;
    const detail = backend.delete(id) ? grokBackendDetail(u.rawOutput) : undefined;
    emit({ type: 'tool_end', id, ok, ...(error ? { error } : {}), ...(output ? { output } : {}), ...(detail ? { detail } : {}) });
    if (ok && !childCalls.has(id)) {
      for (const media of extractToolMedia({
        name: names.get(id),
        kind: kinds.get(id),
        content: u.content,
        rawOutput: u.rawOutput,
      })) {
        emit({ type: 'media', ...media, toolId: id });
      }
    }
  };

  /** A subagent and the call that started it, from whichever names them first. */
  const link = (subagent: string, call: string) => {
    if (subagentCalls.get(subagent) === call) return;
    subagentCalls.set(subagent, call);
    const spawn = spawns.get(call);
    if (spawn) spawn.subagent = subagent;
  };

  const toolCall = (u: Record<string, any>, parentId?: string) => {
    const id = String(u.toolCallId ?? '');
    if (!id || hidden.has(id)) return;
    if (u._meta?.['x.ai/tool']?.name === 'todo_write' || u.title === 'todo_write') {
      hidden.add(id);
      return;
    }
    if (!open.has(id)) {
      open.add(id);
      let name = String(u.title || u._meta?.['x.ai/tool']?.name || u.kind || 'tool');
      if (u._meta?.backend || u.rawInput?.backend) {
        // Titled "Web search:" / "X search:", a label for a query that only comes with the result.
        backend.add(id);
        name = name.replace(/:\s*$/, '') || 'tool';
      }
      const tool = String(u._meta?.['x.ai/tool']?.name || name);
      names.set(id, tool);
      if (typeof u.kind === 'string') kinds.set(id, u.kind);
      if (parentId) childCalls.add(id);
      const input = (u.rawInput && typeof u.rawInput === 'object' ? u.rawInput : {}) as Record<string, any>;
      let sub: { agent: string; model?: string } | undefined;
      if (GROK_SPAWN_TOOLS.has(tool)) {
        // In the background unless asked not to; `general-purpose` when no type is given (its docs).
        spawns.set(id, { background: input.run_in_background !== false });
        const model = typeof input.model === 'string' && input.model ? input.model : undefined;
        sub = { agent: typeof input.subagent_type === 'string' && input.subagent_type ? input.subagent_type : 'general-purpose', model };
      }
      emit({
        type: 'tool_start',
        id,
        name,
        detail: summarizeInput(u.rawInput),
        ...(parentId ? { parentId } : {}),
        ...(sub ? { agent: sub.agent, ...(sub.model ? { model: sub.model } : {}) } : {}),
      });
    }
    if (DONE.has(u.status)) finishTool(id, u);
  };

  const toolUpdate = (u: Record<string, any>) => {
    const id = String(u.toolCallId ?? '');
    if (open.has(id) && !held.has(id) && DONE.has(u.status)) finishTool(id, u);
  };

  /** What Grok says about its subagents and background tasks, on the session that started them. */
  const lifecycle = (u: Record<string, any>): boolean => {
    const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
    switch (u.sessionUpdate) {
      case 'subagent_spawned': {
        const subagent = text(u.subagent_id);
        if (!subagent) return true;
        running.add(subagent);
        // Its call: the one it answered with its id, else the latest spawn call still waiting for one.
        const call = subagentCalls.get(subagent) ?? [...spawns].reverse().find(([id, s]) => !s.subagent && open.has(id))?.[0];
        if (call) link(subagent, call);
        const session = text(u.child_session_id);
        if (session && call) childSessions.set(session, call);
        const model = text(u.model);
        const agent = text(u.subagent_type);
        if (call && (model || agent))
          emit({ type: 'tool_start', id: call, name: names.get(call) ?? 'task', ...(agent ? { agent } : {}), ...(model ? { model } : {}) });
        changed();
        return true;
      }
      case 'subagent_finished': {
        const subagent = text(u.subagent_id);
        if (!subagent) return true;
        running.delete(subagent);
        if (u.will_wake === true) wakeAt = seq++;
        const call = subagentCalls.get(subagent);
        if (call && held.delete(call)) {
          open.delete(call);
          const ok = u.status === 'completed';
          const output = text(u.output)?.trim();
          const error = ok ? undefined : (text(u.error) ?? text(u.status));
          emit({
            type: 'tool_end',
            id: call,
            ok,
            ...(ok && output ? { output: tailText(output) } : {}),
            ...(error ? { error: clip(error, 240) } : {}),
          });
        }
        changed();
        return true;
      }
      // A command it moved to the background does not hold the turn: a server or a watcher would hold it
      // until the turn's time limit (before, it ended with Grok). Only its end, when Grok wakes for it while
      // the turn still waits for a subagent, is followed.
      case 'task_backgrounded':
        changed();
        return true;
      case 'task_completed': {
        if (u.will_wake === true && running.size > 0) wakeAt = seq++;
        changed();
        return true;
      }
    }
    return false;
  };

  /** Grok's notes about its own run: compaction, a recovered request, a model it switched to. */
  const note = (u: Record<string, any>): boolean => {
    if (!GROK_NOTES.has(u.sessionUpdate)) return false;
    closeText();
    const text = (v: unknown) => (typeof v === 'string' && v ? clip(v, 240) : undefined);
    const n = (v: unknown) => (typeof v === 'number' && v > 0 ? v : undefined);
    switch (u.sessionUpdate) {
      case 'auto_compact_completed':
        emit({ type: 'notice', text: t().cliCompacted(PROVIDER_LABEL.grok) });
        return true;
      case 'auto_compact_failed':
        emit({ type: 'notice', text: t().cliCompactFailed(PROVIDER_LABEL.grok, text(u.error) ?? text(u.reason)) });
        return true;
      case 'model_auto_switched':
        if (text(u.new_model_id)) {
          const noticeText = t().cliModelSwitched(PROVIDER_LABEL.grok, String(u.previous_model_id ?? ''), String(u.new_model_id));
          emit({ type: 'notice', text: noticeText });
          if (isPolicyRerouteReason(u.reason)) {
            policyReroutedReason = `${noticeText} (${String(u.reason).trim()})`;
          }
        }
        return true;
      case 'auto_recovery_started':
        emit({ type: 'notice', text: t().cliRetrying(PROVIDER_LABEL.grok, n(u.attempt), n(u.max_retries), text(u.error)) });
        return true;
      case 'auto_recovery_exhausted':
        emit({ type: 'notice', text: t().cliRetryFailed(PROVIDER_LABEL.grok, text(u.error)) });
        return true;
    }
    return false;
  };

  function handle(u: Record<string, any> | undefined): void {
    if (!u) return;
    lastHeard = Date.now();
    if (lifecycle(u) || note(u)) return;
    switch (u.sessionUpdate) {
      case 'agent_message_chunk': {
        const text = u.content?.text;
        if (typeof text === 'string' && text) {
          heard();
          inText = true;
          emit({ type: 'text', text });
          break;
        }
        const items = extractContentMedia(u.content);
        if (items.length) {
          heard();
          closeText();
          for (const item of items) emit({ type: 'media', ...item });
        }
        break;
      }
      case 'agent_thought_chunk': {
        const text = u.content?.text;
        if (typeof text === 'string' && text) {
          heard();
          closeText();
          emit({ type: 'thinking', text });
        }
        break;
      }
      case 'plan': {
        const entries = Array.isArray(u.entries) ? u.entries : [];
        emit({
          type: 'plan',
          entries: entries.map((e: any) => ({
            text: String(e?.content ?? ''),
            status: e?.status === 'completed' || e?.status === 'in_progress' ? e.status : 'pending',
          })),
        });
        break;
      }
      case 'tool_call':
        heard();
        closeText();
        toolCall(u);
        break;
      case 'tool_call_update':
        toolUpdate(u);
        break;
      case 'response_started': // one per model response
        heard();
        break;
      case 'response_completed':
        closeText();
        break;
      case 'turn_completed':
        closeText();
        if (turnOpen && openedAt > wakeAt) wakeAt = -1;
        turnOpen = false;
        changed();
        break;
    }
  }

  /**
   * An update on another session: a subagent's (its calls under the call that started it, its own
   * subagents and tasks counted; its words stay out of the chat). False for a session of no subagent
   * of this turn's.
   */
  function child(sessionId: string, u: Record<string, any> | undefined): boolean {
    const call = childSessions.get(sessionId);
    if (!call || !u) return false;
    lastHeard = Date.now();
    if (lifecycle(u)) return true;
    if (u.sessionUpdate === 'tool_call') toolCall(u, call);
    else if (u.sessionUpdate === 'tool_call_update') toolUpdate(u);
    return true;
  }

  /** Whether the turn has background work at hand: running, or a turn Grok said it would wake for. */
  const busy = () => running.size > 0 || wakeAt >= 0 || turnOpen;

  return {
    handle,
    child,
    /** Remember why we refused a call, to show that instead of grok's generic "not executed". */
    refused(toolCallId: string, label: string) {
      refused.set(toolCallId, label);
    },
    finish: closeText,
    /** The prompt answered: its own turn is over (what comes now is a turn Grok wakes for by itself). */
    answered() {
      closeText();
      turnOpen = false;
    },
    busy,
    /**
     * Resolves once the background work the turn started is done, and the turns Grok woke for with it
     * have ended (`turn_completed`); or, its work done, once Grok has said nothing for `quietMs` with no
     * call of its own still open (a turn that never reports its end).
     */
    idle(quietMs = GROK_WAKE_QUIET_MS): Promise<void> {
      return new Promise((resolve) => {
        let timer: NodeJS.Timeout | undefined;
        const check = () => {
          if (timer) clearTimeout(timer);
          if (!busy()) {
            onChange = undefined;
            return resolve();
          }
          if (running.size > 0) return;
          const wait = quietMs - (Date.now() - lastHeard);
          if (wait <= 0 && ![...open].some((id) => !held.has(id))) {
            onChange = undefined;
            return resolve();
          }
          timer = setTimeout(check, Math.max(wait, 1000));
          timer.unref?.();
        };
        onChange = check;
        check();
      });
    },
    /** The turn is over: background work still at work was cut off with it. */
    cutOff() {
      for (const id of [...held]) {
        held.delete(id);
        open.delete(id);
        emit({ type: 'tool_end', id, ok: false, error: t().backgroundCutOff });
      }
    },
    /** The most recent tool call that did not complete, with grok's stated reason. */
    get lastFailure() {
      return lastFailure;
    },
    get policyReroutedReason() {
      return policyReroutedReason;
    },
  };
}

/** Explains a turn grok ended itself (`stopReason: "cancelled"`) without us cancelling it. */
export function describeGrokCancel(failure: { tool: string; reason?: string } | undefined, permission: Permission): string {
  const m = t();
  if (!failure) return m.grokCancelledNoReason;
  const hint = permission === 'full' ? '' : m.grokCancelHint(m.permission[permission]);
  return m.grokCancelled(failure.tool, failure.reason) + hint;
}

/** The tool library's MCP servers in ACP's form (`acpMcpServers`); Grok adds the ones from its own config files. */
export function grokMcpServers(servers: McpServerSpec[], http = true): Record<string, unknown>[] {
  return acpMcpServers(servers, http, 'grok');
}

/** `costUsdTicks` are 1e-10 USD. */
const TICKS_PER_USD = 1e10;

/**
 * Variables that make Grok leave out, for one run, the skills, MCP servers and hooks it loads from
 * Claude Code's and Cursor's settings (Claude Code plugins' skills too, but not their hooks), and
 * its memory. Its own skills, MCP servers and hooks have no such switch (they are turned off in
 * ~/.grok/config.toml), and neither have instruction files, its own subagents or plugins. Its subagents
 * as a whole have one (`GROK_SUBAGENTS`), and its question form is always off.
 */
export function grokNativeEnv(off: readonly NativePart[] = [], on: readonly NativeOnPart[] = []): Record<string, string> {
  return {
    // Its question form (`ask_user_question`), which Harness Relay answers with -32601: the agent asks in
    // its reply instead (`[ASK_USER]`). Grok 1.0.92 reads it.
    GROK_ASK_USER_QUESTION: '0',
    // Its own `/goal`, which goes on by itself where Harness Relay tracks a goal of its own (Grok 1.0.92's docs).
    GROK_GOAL: '0',
    // Its background workflows and deep research, unless the account turns them on (`NATIVE_ON_SUPPORT`).
    ...(on.includes('workflows') ? {} : { GROK_WORKFLOWS: '0' }),
    // All its subagents (`spawn_subagent`), the built-in ones too.
    ...(off.includes('subagents') ? { GROK_SUBAGENTS: '0' } : {}),
    ...(off.includes('skills') ? { GROK_CLAUDE_SKILLS_ENABLED: 'false', GROK_CURSOR_SKILLS_ENABLED: 'false' } : {}),
    ...(off.includes('mcp') ? { GROK_CLAUDE_MCPS_ENABLED: 'false', GROK_CURSOR_MCPS_ENABLED: 'false' } : {}),
    ...(off.includes('memory') ? { GROK_MEMORY: '0' } : {}),
    ...(off.includes('hooks') ? { GROK_CLAUDE_HOOKS_ENABLED: 'false', GROK_CURSOR_HOOKS_ENABLED: 'false' } : {}),
  };
}

/**
 * Bounds on Grok's subagents, where a run has them: at most four at once (Grok's own default is 32),
 * and none of their own (a depth of 1, only the agent itself starts them; Grok clamps it to at least 1).
 * Its turn waits for them (`idle()`), so each one it starts keeps the turn going.
 */
export const GROK_SUBAGENT_CAPS = { GROK_MAX_CONCURRENT_SUBAGENTS: '4', GROK_SUBAGENTS_MAX_DEPTH: '1' } as const;

/** The environment of one run: the user's, what leaves out Grok's own setup, and the sandbox for the permission. */
export function grokEnv(
  o: Pick<RunOptions, 'env' | 'nativeOff' | 'nativeOn' | 'permission' | 'addDirs' | 'protectedPaths'>,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const sandbox = grokSandboxProfile(o.permission, platform, grokReadWrite(o.addDirs), o.protectedPaths);
  const caps = o.nativeOff?.includes('subagents') ? {} : GROK_SUBAGENT_CAPS;
  return applyAgentTelemetryEnv(
    'grok',
    { ...o.env, ...grokNativeEnv(o.nativeOff, o.nativeOn), ...caps, ...(sandbox ? { GROK_SANDBOX: sandbox } : {}) },
    undefined,
    platform,
  );
}

/**
 * The models typed for an endpoint (Custom…) that its list leaves out, of the Grok runs under way, per
 * Grok home (its real path) and with how many runs hold each: every write of the models' block there
 * keeps their tables until those runs end (`grokBlockEndpoints`).
 */
const typedModels = new Map<string, Map<string, number>>();

/** Keeps `model` of endpoint `id` in the models' block of `home` until the function returned is called. */
export function holdGrokTypedModel(home: string, id: string, model: string): () => void {
  const key = realPath(home);
  const held = typedModels.get(key) ?? new Map<string, number>();
  typedModels.set(key, held);
  const entry = JSON.stringify([id, model]);
  held.set(entry, (held.get(entry) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (held.get(entry) ?? 1) - 1;
    if (left > 0) held.set(entry, left);
    else held.delete(entry);
    if (!held.size && typedModels.get(key) === held) typedModels.delete(key);
  };
}

/** The endpoints of the models' block of `home`: each with the typed models that runs under way there hold. */
export function grokBlockEndpoints(home: string, endpoints: readonly RunEndpoint[]): RunEndpoint[] {
  const held = typedModels.get(realPath(home));
  if (!held?.size) return endpoints.map((e) => ({ ...e, models: [...e.models] }));
  const typed = [...held.keys()].map((k) => JSON.parse(k) as [string, string]);
  return endpoints.map((e) => {
    const extra = typed.filter(([id, model]) => id === e.id && !e.models.includes(model)).map(([, model]) => model);
    return { ...e, models: [...e.models, ...new Set(extra)] };
  });
}

export const grokRunner: AgentRunner = {
  provider: 'grok',
  async run(given): Promise<RunResult> {
    if (given.signal.aborted) throw new AgentRunError(t().stopped, true);
    // On the user's own endpoint: its model as Grok's config names it (`writeGrokModels`), no effort
    // (Grok takes none for a model it does not know), and its key in the variable that model names.
    const endpoint = endpointRunModel(given.backends, given.model, PROVIDER_LABEL.grok);
    const o = endpoint
      ? { ...given, model: grokEndpointModelId(endpoint.endpoint.id, endpoint.model), effort: endpointEffort('grok', given.effort) }
      : given;
    // Model and effort are set per session below: `grok agent --reasoning-effort` does not reach ACP sessions.
    const args = ['agent', '--no-leader', 'stdio'];
    const readWrite = grokReadWrite(o.addDirs);
    const sandbox = grokSandboxProfile(o.permission, process.platform, readWrite, o.protectedPaths);
    const env = endpoint ? endpointKeyEnv(grokEnv(o), endpoint) : grokEnv(o);
    // A model typed for an endpoint (Custom…) that its list leaves out gets a table too, or Grok would
    // refuse it (Claude Code and Codex run any model named on an endpoint). It is held for the whole
    // run, so that another run's write of the block in the same home (another member's, the lead
    // agent's) keeps its table while this Grok may still read it.
    const release =
      endpoint && !endpoint.endpoint.models.includes(endpoint.model)
        ? holdGrokTypedModel(grokHome(env), endpoint.endpoint.id, endpoint.model)
        : () => undefined;
    const writeModels = (wrote: GrokOwnWrite = () => undefined) => {
      const home = grokHome(env);
      try {
        wrote('config.toml', writeGrokModels(home, grokBlockEndpoints(home, o.backends?.endpoints ?? []), Boolean(endpoint)));
      } catch (err) {
        throw new AgentRunError(t().grokModelsFailed(join(home, 'config.toml'), (err as Error).message));
      }
    };
    try {
      if (isRelayProfile(sandbox)) {
        const deny = o.protectedPaths ?? agentProtectedReads();
        // A path its sandbox would read as a pattern would be left unprotected: the run does not start.
        const pattern = patternPath(deny);
        if (pattern) throw new AgentRunError(t().protectedPattern(pattern));
        const home = grokHome(env);
        // Grok reads its settings after its sandbox is on, so they cannot be denied: they are checked
        // around the turn instead, and put back when a command changed them.
        const bins = commandPaths(o.bin, env);
        let settle: () => string[];
        let settleProgram: () => string[] = () => [];
        // In use until the turn ends: no other run's write drops its block meanwhile.
        const releaseProfile = holdGrokProfile(sandbox);
        try {
          settle = guardGrokSettings(home, (wrote) => {
            try {
              wrote(
                'sandbox.toml',
                writeGrokProfile(home, [...deny, ...grokPrograms(home, bins)], readWrite, sandbox, grokProfilesInUse()),
              );
            } catch (err) {
              throw new AgentRunError(t().grokSandbox((err as Error).message));
            }
            writeModels(wrote);
          });
        } catch (err) {
          releaseProfile();
          throw err instanceof AgentRunError ? err : new AgentRunError(t().grokSandbox((err as Error).message));
        }
        try {
          if (process.platform === 'linux') settleProgram = guardGrokProgram(home, bins);
        } catch (err) {
          settle(); // the turn does not run: its settings guard ends here
          releaseProfile();
          throw new AgentRunError(t().grokSandbox((err as Error).message));
        }
        let result: RunResult;
        try {
          result = await grokTurn(o, args, sandbox, env);
        } finally {
          releaseProfile();
          const changed = [...settle(), ...settleProgram()];
          // Thrown from here, it takes the place of the turn's own result or error.
          // eslint-disable-next-line no-unsafe-finally
          if (changed.length) throw new AgentRunError(t().grokSettingsChanged(changed.join(', ')));
        }
        return result;
      }
      writeGrokOwn(grokHome(env), writeModels);
      // Awaited here: the hold is released in `finally` only once the turn is over.
      return await grokTurn(o, args, sandbox, env);
    } finally {
      release();
    }
  },
};

/** Resolves when `signal` aborts. */
function aborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => (signal.aborted ? resolve() : signal.addEventListener('abort', () => resolve(), { once: true })));
}

/**
 * Steering a Grok turn (`RunOptions.onSteer`): `x.ai/interject`, an ACP extension method (`_x.ai/interject`
 * on the wire, as `_x.ai/session_notification` is), with `{ sessionId, interjectionId, content }`, the
 * content as ACP content blocks. Grok injects interjections into the running turn as user messages at
 * its next safe point ("Injected mid-turn interjections as standalone synthetic user messages"; ones
 * that come as the turn is ending are drained before it completes) and tells the client about each one
 * by its id: `x.ai/session/interjection` once it took it, `x.ai/session/unsent_message` when it did not.
 * Read in grok 1.0.92's binary (its `InterjectRequest` with `interjectionId`, its extension methods'
 * list, those notifications, the TUI's own `x.ai/interject`), not run. So a message counts as taken
 * once Grok answered the request or said it took it, and as refused when it answered with an error or
 * said it was not sent, or the prompt ended first.
 */
export class GrokInterjections {
  private waiting = new Map<string, (taken: boolean) => void>();
  private closed = false;

  constructor(
    private conn: { request(method: string, params?: unknown): Promise<unknown> },
    private sessionId: string,
  ) {}

  readonly steer: SteerTurn = (text) => {
    if (this.closed) return Promise.resolve(false);
    const interjectionId = randomUUID();
    return new Promise<boolean>((resolve) => {
      this.waiting.set(interjectionId, resolve);
      this.conn.request('_x.ai/interject', { sessionId: this.sessionId, interjectionId, content: [{ type: 'text', text }] }).then(
        () => this.answer(interjectionId, true),
        () => this.answer(interjectionId, false),
      );
    });
  };

  /** A notification of Grok's: true when it was about an interjection (taken, or not sent). */
  handle(method: string, params: any): boolean {
    const name = method.replace(/^_/, '');
    if (name !== 'x.ai/session/interjection' && name !== 'x.ai/session/unsent_message') return false;
    const id = typeof params?.interjectionId === 'string' ? params.interjectionId : '';
    if (id) this.answer(id, name === 'x.ai/session/interjection');
    return true;
  }

  /** The prompt has ended: what is still waiting was not taken into it. */
  close(): void {
    this.closed = true;
    for (const id of [...this.waiting.keys()]) this.answer(id, false);
  }

  private answer(id: string, taken: boolean): void {
    const resolve = this.waiting.get(id);
    if (!resolve) return;
    this.waiting.delete(id);
    resolve(taken);
  }
}

/** One Grok turn over ACP, in its sandbox for the permission (`sandbox`, set in `env`). */
async function grokTurn(o: RunOptions, args: string[], sandbox: string | undefined, env: NodeJS.ProcessEnv): Promise<RunResult> {
  let child: ChildProcess | undefined;
  let sessionId: string | undefined;
  let userAborted = false;
  let timedOut = false;
  // Ends the grok process: once the turn is over, or when a cancel is not honoured in time.
  const stop = new AbortController();
  const stopSoon = (ms: number) => setTimeout(() => stop.abort(), ms).unref();

  const conn = new JsonRpcConnection((line) => child?.stdin?.write(line + '\n'));
  // The calls it reports ended: a request about one is withdrawn, or not asked at all.
  const endedCalls = new AcpEndedCalls();
  const updates = createGrokUpdateHandler(o.onEvent);
  /** Messages sent into the running turn (steering), once the prompt is out. */
  let interjections: GrokInterjections | undefined;
  conn.onNotification = (method, params) => {
    if (interjections?.handle(method, params)) return;
    if (method === 'session/update' || method === '_x.ai/session_notification') endedCalls.note(params?.sessionId, params?.update);
    // Background tasks have methods of their own besides the session notification (Grok 1.0.92).
    const own = /^_?x\.ai\/task_(backgrounded|completed)$/.test(method);
    if (method !== 'session/update' && method !== '_x.ai/session_notification' && !own) return;
    if (!sessionId) return; // pre-session noise
    // Another session: a subagent's (the handler knows those of this turn), or not this turn's.
    if (params?.sessionId !== sessionId) return void updates.child(String(params?.sessionId), params?.update);
    updates.handle(params.update);
  };
  conn.onRequest = async (method, params, withdrawn) => {
    if (method !== 'session/request_permission') throw new RpcError(-32601, `${method} is not supported`);
    const call: GrokToolCall = params?.toolCall ?? {};
    let decision = grokPermissionDecision(o.permission, call);
    // Not covered by the permission: the user decides, when the conversation asks.
    if (!decision.allow && o.requestApproval) {
      // Not asked, or withdrawn, when the CLI withdrew it (no answer goes) or reported its call ended:
      // neither is the user's refusal.
      const asked = await askUnlessEnded(endedCalls, params, withdrawn, (signal) => o.requestApproval!(grokApprovalRequest(call), signal));
      if ('gone' in asked) return asked.gone === 'withdrawn' ? null : endedAnswer(Array.isArray(params?.options) ? params.options : []);
      const answer = asked.answer;
      decision = answer.allow ? { allow: true } : declined(call, answer.note);
    }
    if (!decision.allow && call.toolCallId) updates.refused(call.toolCallId, decision.label);
    return answerPermission(decision, Array.isArray(params?.options) ? params.options : []);
  };

  const onAbort = () => {
    userAborted = true;
    if (sessionId) conn.notify('session/cancel', { sessionId });
    stopSoon(2000);
  };
  o.signal.addEventListener('abort', onAbort, { once: true });

  const exited = runProcess({
    bin: o.bin,
    args,
    cwd: o.cwd,
    env,
    signal: stop.signal,
    timeoutMs: turnTimeoutMs(o),
    keepStdinOpen: true,
    onSpawn: (c) => (child = c),
    onLine: conn.handleLine,
  }).then(
    (res) => {
      timedOut = res.timedOut;
      const why = res.timedOut ? t().timedOut : tail(res.stderr) || t().exitedWithoutTurn('grok', res.code);
      conn.close(new AgentRunError(sandbox && /sandbox/i.test(res.stderr) ? t().grokSandbox(why) : why));
      return res;
    },
    (err: Error) => {
      conn.close(err);
      throw err;
    },
  );
  exited.catch(() => undefined); // surfaced through the pending requests instead

  try {
    const init = await conn.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
    const mcpServers = grokMcpServers(o.mcpServers ?? [], Boolean(init?.agentCapabilities?.mcpCapabilities?.http));
    const sessionMeta = { rules: o.systemPrompt, yoloMode: o.permission === 'full' };
    let configOptions: any[] | undefined;
    if (o.sessionId) {
      const r = await conn.request('session/resume', { sessionId: o.sessionId, cwd: o.cwd, mcpServers, _meta: sessionMeta });
      sessionId = o.sessionId;
      configOptions = r?.configOptions;
    } else {
      const r = await conn.request('session/new', { cwd: o.cwd, mcpServers, _meta: sessionMeta });
      sessionId = String(r?.sessionId ?? '');
      if (!sessionId) throw new AgentRunError(t().grokNoSession);
      configOptions = r?.configOptions;
    }
    o.onEvent({ type: 'session', sessionId });
    if (userAborted) throw new AgentRunError(t().stopped, true);

    for (const [configId, value, rejected] of [
      ['model', o.model, t().grokRejectedModel],
      ['reasoning_effort', o.effort, t().grokRejectedEffort],
    ] as const) {
      const opt = configOptions?.find((c: any) => c?.id === configId);
      if (!value || value === opt?.currentValue) continue;
      if (configId === 'reasoning_effort' && Array.isArray(opt?.options)) {
        const offered = opt.options.map((x: any) => (typeof x?.value === 'string' ? x.value : '')).filter(Boolean);
        if (!offered.includes(value)) continue;
      }
      const next = await conn.request('session/set_config_option', { sessionId, configId, value }).catch((err: Error) => {
        throw new AgentRunError(rejected(value, err.message));
      });
      if (Array.isArray(next?.configOptions)) configOptions = next.configOptions;
    }

    const prompting = conn.request('session/prompt', { sessionId, prompt: acpPrompt(o.prompt, o.images) });
    // From now on a message the user sends may go into the turn (steering), until the prompt answers.
    interjections = new GrokInterjections(conn, sessionId);
    o.onSteer?.(interjections.steer);
    const result = await prompting;
    o.onSteer?.(undefined);
    interjections.close();
    updates.answered();
    // Background work it started (subagents, commands) wakes Grok for a turn of its own once it ends:
    // the turn goes on until that is done, what comes meanwhile in the same reply, within the turn's
    // time (or until Grok exits, or the user stops it).
    if (updates.busy() && !userAborted && result?.stopReason !== 'cancelled') {
      await Promise.race([
        updates.idle(),
        exited.then(
          () => undefined,
          () => undefined,
        ),
        aborted(o.signal),
      ]);
    }
    updates.finish();
    updates.cutOff();
    if (userAborted) throw new AgentRunError(t().stopped, true);
    // Out of time while it waited for background work once the prompt had answered: the answer stands,
    // and what was still at work shows as cut off (`cutOff()` above).
    if (timedOut && (!result || result.stopReason === 'cancelled')) throw new AgentRunError(t().timedOut);
    if (result?.stopReason === 'cancelled') throw new AgentRunError(describeGrokCancel(updates.lastFailure, o.permission));
    if (result?.stopReason === 'refusal') throw new AgentRunError(t().openRefusal(PROVIDER_LABEL.grok), false, undefined, undefined, true);

    const u = result?._meta?.usage ?? {};
    return {
      sessionId,
      costUsd: typeof u.costUsdTicks === 'number' ? u.costUsdTicks / TICKS_PER_USD : undefined,
      inputTokens: typeof u.inputTokens === 'number' ? u.inputTokens : undefined,
      outputTokens: typeof u.outputTokens === 'number' ? u.outputTokens : undefined,
      ...(updates.policyReroutedReason ? { policyRefusal: true, policyRefusalReason: updates.policyReroutedReason } : {}),
    };
  } catch (err) {
    if (userAborted) throw new AgentRunError(t().stopped, true);
    if (err instanceof AgentRunError) throw err;
    throw new AgentRunError(err instanceof Error ? err.message : String(err));
  } finally {
    o.onSteer?.(undefined);
    interjections?.close();
    o.signal.removeEventListener('abort', onAbort);
    child?.stdin?.end(); // grok exits when its stdin closes
    stopSoon(3000);
    await exited.catch(() => undefined);
  }
}
