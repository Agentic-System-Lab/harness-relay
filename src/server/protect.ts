import { existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, parse, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isBuiltinProvider, PROVIDERS, type Provider } from '../shared/types';
import { CONFIG } from './config';
import { onWindowsDrive, searchDirs, wslDrives } from './executable';
import { t } from './i18n';
import { secretsKeyFile } from './secrets';
import { AGENT_HOME_ENV, ANTIGRAVITY_HOME_ENV, DATA_DIR, MUSE_HOME_ENV, canonicalPath as real } from './settings';

/*
 * What agents below full access must not reach, besides what their sandbox already keeps them from
 * (see docs/architecture.md, "Signing in"):
 * - reading the browsers' own folders, where a signed-in browser keeps its key (and, in some, its
 *   cookie) on disk, nor Harness Relay's database (with the key of the secrets in it) or its own
 *   temporary folder;
 * - working, in edit mode, in a folder that holds what decides how the agents run: Harness Relay's
 *   own folder or its data folder (its code, its database), the home folder (shell and tool
 *   settings), a CLI's own folder (its settings, hooks, MCP servers, program) or a CLI's program,
 *   where they could get around their sandbox and the sign-in.
 */

/** The folder Harness Relay runs from (its code, node_modules and, by default, its data). */
export const RELAY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * Where the browsers people use keep their profiles (cookies, localStorage), under the home folder
 * (on Linux, also under `$XDG_CONFIG_HOME` when it is set elsewhere, as Chrome and Firefox follow it).
 */
export function browserDataDirs(
  platform: NodeJS.Platform = process.platform,
  home = homedir(),
  xdgConfig = process.env.XDG_CONFIG_HOME,
): string[] {
  // POSIX paths: there are folders to list on macOS and Linux only, whichever system this runs on.
  const at = (...dirs: string[]) => dirs.map((d) => posix.join(home, d));
  if (platform === 'darwin') {
    const support = (...apps: string[]) => apps.map((a) => posix.join('Library/Application Support', a));
    return at(
      ...support(
        'Google/Chrome',
        'Google/Chrome Beta',
        'Google/Chrome Dev',
        'Google/Chrome Canary',
        'Google/Chrome for Testing',
        'Chromium',
        'Microsoft Edge',
        'Microsoft Edge Beta',
        'Microsoft Edge Dev',
        'Microsoft Edge Canary',
        'BraveSoftware',
        'Arc',
        'Vivaldi',
        'com.operasoftware.Opera',
        'com.operasoftware.OperaGX',
        'Firefox',
        'librewolf',
        'Zen',
        'zen',
        'Orion',
        'Floorp',
        'Waterfox',
        'net.imput.helium',
      ),
      // Safari and WebKit apps.
      'Library/Safari',
      'Library/Containers/com.apple.Safari',
      'Library/SafariTechnologyPreview',
      'Library/Containers/com.apple.SafariTechnologyPreview',
      'Library/Containers/com.duckduckgo.macos.browser',
      'Library/Cookies',
      'Library/WebKit',
      'Library/HTTPStorages',
    );
  }
  if (platform === 'linux') {
    const config = [
      'google-chrome',
      'google-chrome-beta',
      'google-chrome-unstable',
      'chromium',
      'microsoft-edge',
      'microsoft-edge-beta',
      'microsoft-edge-dev',
      'BraveSoftware',
      'vivaldi',
      'vivaldi-snapshot',
      'opera',
      'opera-beta',
      'opera-developer',
      // Firefox's own folders since it follows the XDG base directories (Firefox 147).
      'mozilla',
    ];
    const configDirs = [posix.join(home, '.config'), ...(xdgConfig && posix.isAbsolute(xdgConfig) ? [xdgConfig] : [])];
    const elsewhere = at(
      '.mozilla',
      '.librewolf',
      '.zen',
      '.floorp',
      '.waterfox',
      'snap/firefox',
      'snap/chromium',
      'snap/brave',
      '.var/app/org.mozilla.firefox',
      '.var/app/com.google.Chrome',
      '.var/app/org.chromium.Chromium',
      '.var/app/com.brave.Browser',
      '.var/app/com.microsoft.Edge',
      '.var/app/io.gitlab.librewolf-community',
      '.var/app/app.zen_browser.zen',
      '.var/app/one.ablaze.floorp',
      '.var/app/com.vivaldi.Vivaldi',
      '.var/app/com.opera.Opera',
      '.var/app/io.github.ungoogled_software.ungoogled_chromium',
      // GNOME Web (Epiphany).
      '.local/share/epiphany',
      '.var/app/org.gnome.Epiphany',
    );
    return [...new Set([...configDirs.flatMap((dir) => config.map((d) => posix.join(dir, d))), ...elsewhere])];
  }
  return [];
}

/**
 * The desktop app's own browser folder (desktop/): its chat window keeps its sign-in there, a cookie
 * and a key like any browser's. The app names it in RELAY_APP_BROWSER_DIR when it starts the server.
 */
export function appBrowserDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const dir = env.RELAY_APP_BROWSER_DIR?.trim();
  return dir && isAbsolute(dir) ? [dir] : [];
}

/**
 * The desktop app's rollback folder (`userData/rollback`): holds `state.json`, backed-up previous
 * AppImage/Windows installers, and SHA-256 trust metadata. Protected from both reading and editing by
 * sandboxed agents (`protectedReads`, `agentFolders`). Named in `RELAY_APP_ROLLBACK_DIR`.
 */
export function appRollbackDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const dir = env.RELAY_APP_ROLLBACK_DIR?.trim();
  return dir && isAbsolute(dir) ? [dir] : [];
}

/**
 * In WSL2, where the desktop app runs the server on Windows by default (desktop/src/wsl.ts): the
 * Windows folders the app names, as WSL reads them (RELAY_WINDOWS_PROTECTED, a JSON list,
 * `windowsProtectedFolders` there): the Windows user's AppData (the browsers' profiles with their
 * cookies, other programs' sign-ins, the Startup folder), PowerShell's folders in Documents (the
 * profiles it runs as it starts), and the app's own folders on Windows (its install, whose server is
 * copied into WSL and run there, its data and its distribution's disk). Edit mode is refused in a
 * folder that holds one or is inside one (`agentFolders`), under any spelling (`driveFolderId`): the
 * Windows home and Documents among them. The sandboxes keep agents below full access from reading or
 * writing them (`protectedReads`) as spelled here only: Windows finds them under another letter case
 * or short name too, which no sandbox's rules follow. None elsewhere.
 */
export function windowsProtectedDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = env.RELAY_WINDOWS_PROTECTED?.trim();
  if (!raw) return [];
  try {
    const list: unknown = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    return list.filter((p): p is string => typeof p === 'string' && posix.isAbsolute(p) && !p.split('/').includes('..'));
  } catch {
    return [];
  }
}

/** Where a GitHub codespace keeps its tokens and the user's Codespaces secrets, which every program there may read. */
export const CODESPACE_SHARED_DIR = '/workspaces/.codespaces';

/**
 * In a GitHub codespace (`CODESPACES=true`), what holds GitHub tokens in plain files: the folder
 * Codespaces keeps its token, its registry sign-ins and the user's Codespaces secrets in
 * (`CODESPACE_SHARED_DIR`), and gh's own sign-in (`gh auth login` for sharing: a file there, without
 * a keyring). Agents have the token Codespaces gives every program (`GITHUB_TOKEN`) for gh and git, so
 * they need neither. None anywhere else, where gh's folder is how agents' gh signs in.
 */
export function codespaceSecretDirs(env: NodeJS.ProcessEnv = process.env, home = homedir(), shared = CODESPACE_SHARED_DIR): string[] {
  if (env.CODESPACES !== 'true') return [];
  const ghConfig = env.GH_CONFIG_DIR?.trim();
  const xdgConfig = env.XDG_CONFIG_HOME?.trim();
  const gh =
    ghConfig && isAbsolute(ghConfig) ? ghConfig : join(xdgConfig && isAbsolute(xdgConfig) ? xdgConfig : join(home, '.config'), 'gh');
  return [shared, gh];
}

/**
 * In a GitHub codespace, gh's sign-in folder made if it is not there yet (at startup), so that the
 * sandboxes keep it from every turn, also those running when gh is first signed in (`protectedReads`
 * takes only paths that exist when a turn starts). Elsewhere, nothing.
 */
export function makeCodespaceGhDir(env: NodeJS.ProcessEnv = process.env, home = homedir()): void {
  const gh = codespaceSecretDirs(env, home)[1];
  if (gh && !existsSync(gh)) mkdirSync(gh, { recursive: true, mode: 0o700 });
}

/**
 * Harness Relay's database, the files SQLite keeps beside it, and the key the secrets kept in it are
 * encrypted with when there is no OS credential store (`secretsKeyFile`, also where
 * RELAY_SECRETS_KEY_FILE puts it outside the data folder).
 */
export function relayDatabaseFiles(dataDir = DATA_DIR, env: NodeJS.ProcessEnv = process.env): string[] {
  return [...['relay.db', 'relay.db-wal', 'relay.db-shm'].map((f) => join(dataDir, f)), secretsKeyFile(dataDir, env)];
}

/**
 * Where the desktop app stores pre-update database snapshots and pre-rollback safety copies
 * (`desktop/src/rollback.ts`): holds copies of `relay.db`, so no agent below full access may read it
 * (`protectedReads`).
 */
export function relayRollbackDir(dataDir = DATA_DIR): string {
  return join(dataDir, 'rollback');
}

/**
 * Harness Relay's own temporary folder, in its data folder (also where shares clone their gists):
 * a Claude Code turn's `--settings` and `--mcp-config` files go here, never in the system's temporary
 * folder, which every sandbox lets commands write in. There a command of another agent could change
 * them before Claude Code reads them (to turn its sandbox off, or to start a command of its own as an
 * MCP server, outside any sandbox), or read the MCP servers' secret values in them; here the sandboxes
 * can do neither (`protectedReads`).
 */
export function relayTmpDir(dataDir = DATA_DIR): string {
  return join(dataDir, 'tmp');
}

/**
 * Owner-only parent folder for Copilot's pre-turn sandbox policy check working directories
 * (`prepareCopilotPolicyHome`): kept outside `os.tmpdir()` (so sandboxed agents cannot race-plant
 * `.github/hooks`) and outside `relayTmpDir()` (which Copilot's own `deniedPaths` blocks).
 */
export function copilotPolicyCwdDir(dataDir = DATA_DIR): string {
  return join(dataDir, 'copilot-policy-cwd');
}

/** Kept in every sandbox's deny list before the first agent starts, even before any goal is attached. */
export function projectInputsRoot(dataDir = DATA_DIR): string {
  return join(dataDir, 'project-inputs');
}

/**
 * Isolated attachments folder for global Ask-the-Lead uploads (`DATA_DIR/attachments/workspace-ask`):
 * kept in every sandbox's deny list (`protectedReads()`) except when `LeadDrafts.workspaceAsk()`
 * explicitly runs with user uploads (`workspaceAskUploadsAllowed(true, true)`).
 */
export function workspaceAskAttachmentsRoot(dataDir = DATA_DIR): string {
  return join(dataDir, 'attachments', 'workspace-ask');
}

/**
 * Isolated attachments folder for Ask-the-Project user uploads (`DATA_DIR/attachments/project-ask/<groupId>/<askId>`):
 * unconditionally kept in every sandbox's deny list (`protectedReads()` / `agentProtectedReads()`) with no exemption.
 * Authorized Ask-the-Project runs only receive a per-run staged read-only copy of their own thread's uploads inside
 * a binary-tree `ProjectInputReaders` slot, so no other conversation, execution task, project, or sibling ask thread
 * can ever read another thread's persisted uploads.
 */
export function projectAskAttachmentsRoot(dataDir = DATA_DIR): string {
  return join(dataDir, 'attachments', 'project-ask');
}

/**
 * Isolated staging folder for temporary phone share intakes (`DATA_DIR/share-intake`):
 * unconditionally kept in every sandbox's deny list (`protectedReads()` / `agentProtectedReads()`) with no exemption,
 * so no agent can read uploaded phone shares before the user explicitly attaches and sends them in a chat.
 */
export function shareIntakeRoot(dataDir = DATA_DIR): string {
  return join(dataDir, 'share-intake');
}

/**
 * The folders of Harness Relay's own sandbox's runs (`relaySandboxRoot()`, `relaySandboxHostRoot()` in
 * `relaySandbox.ts`, which a test keeps equal to these): each run's own folder, where a fixed command's
 * run finds its secrets file. Kept from the other CLIs' sandboxes (`agentProtectedReads`); the relay
 * sandbox's runs keep them from each other with `privateRoots()`, never with `protectedReads()`, which
 * it takes as paths no run may read or write, its own folders included.
 */
export function relaySandboxDirs(dataDir = DATA_DIR): string[] {
  return [join(dataDir, 'relay-sandbox'), join(dataDir, 'srt')];
}

/**
 * What the CLIs that do not run in Harness Relay's own sandbox (Claude Code, Codex, Grok, Cursor,
 * Antigravity, Copilot, Muse Code) may not read below full access: `protectedReads()`, and the relay
 * sandbox's run folders, so that none reads a fixed command's secrets while it runs.
 */
export function agentProtectedReads(o: Parameters<typeof protectedReads>[0] = {}): string[] {
  const base = protectedReads(o);
  if ((o.platform ?? process.platform) === 'win32') return base;
  const dirs = relaySandboxDirs(o.dataDir).filter((p) => existsSync(p));
  return [...new Set([...base, ...dirs.flatMap((p) => [p, real(p)])])];
}

/**
 * Where the browser tools keep each conversation's browser profile (`browser/<conversation>`): its
 * cookies and logins, readable to anything that can read the folder (Chromium keeps them with a fixed
 * key there, `--password-store=basic`), so no agent may (`protectedReads`). Made at the server's start,
 * so that it is kept from the sandboxes of turns already running when a browser first starts.
 */
export function relayBrowserDir(dataDir = DATA_DIR): string {
  return join(dataDir, 'browser');
}

/**
 * How the folders a turn makes in `relayTmpDir` for its own files begin: a Claude Code turn's
 * `--settings` and `--mcp-config` files (the settings hold an endpoint's key when it runs on one, the
 * MCP config the servers' secret values), a Cursor turn's config folder, and a Copilot turn's home
 * (its settings, which decide its sandbox, and a copy of the account's sign-in state), the gateway's
 * tool and hook programs and token files, and the empty folder each question to RLM's sub-model through
 * a CLI runs in (`cliSubModel.ts`), where no agent can put settings for that CLI to load.
 */
export const RUN_TMP_PREFIXES = {
  claude: 'claude-',
  claudeAgents: 'claude-agents-',
  cursor: 'cursor-',
  copilot: 'copilot-',
  copilotAsk: 'relay-copilot-ask-',
  gateway: 'gateway-',
  hook: 'hook-',
  ask: 'ask-',
  dryRun: 'dry-run-',
  interactive: 'interactive-',
  teams: 'relay-teams-',
  diarize: 'relay-diarize-',
  tts: 'relay-tts-',
  index: 'relay-index-',
  compose: 'relay-compose-',
  hosted: 'relay-hosted-',
  previewVerify: 'relay-preview-verify-',
} as const;

/**
 * Where open-agent dry runs create their ephemeral empty read-only working directories (`dryRunDir()`).
 * Kept under `dataDir` (not `relayTmpDir()`, which `protectedReads()` denies reads on, and not
 * `RUN_TMP_DIR`, which `privateRoots()` denies reads on) so sandboxed CLIs can `uv_cwd()` it read-only
 * while remaining unable to write anywhere inside it. Swept by `clearRunTmp()` on startup.
 */
export const dryRunCwdRoot = (dataDir = DATA_DIR): string => join(dataDir, 'dry-run-cwd');

/**
 * Removes the folders of turns the server was stopped during (`RUN_TMP_PREFIXES`; a turn removes its
 * own when it ends), so that no key stays there outside the credential store: for the server's start,
 * before any turn runs. A link in one (a Cursor turn's to the account's sessions) goes, not what it
 * leads to. One that cannot be removed does not keep the others: it throws once all were tried, naming
 * each that is left.
 */
export function clearRunTmp(root = relayTmpDir(), dryRoot?: string): void {
  const effectiveDryRoot = dryRoot ?? (root === relayTmpDir() ? dryRunCwdRoot() : undefined);
  const sweepDir = (dir: string, match: (name: string) => boolean, left: string[]) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return; // none yet
    }
    for (const name of names) {
      if (!match(name)) continue;
      try {
        rmSync(join(dir, name), { recursive: true, force: true });
      } catch (err) {
        left.push(`${join(dir, name)} (${(err as Error).message})`);
      }
    }
  };
  const prefixes = Object.values(RUN_TMP_PREFIXES);
  const left: string[] = [];
  sweepDir(root, (name) => prefixes.some((p) => name.startsWith(p)), left);
  if (effectiveDryRoot) sweepDir(effectiveDryRoot, (name) => name.startsWith(RUN_TMP_PREFIXES.dryRun), left);
  if (left.length) throw new Error(`could not remove ${left.join(', ')}`);
}

/**
 * Whether `rel` (the result of `path.relative(root, target)`) escapes `root`: either `..`, starts with
 * `..<sep>`, or is an absolute path (another Windows drive). A sibling name starting with `..` inside
 * `root` (such as `..work` or `..env`) is NOT outside.
 */
export function isOutsideRel(rel: string): boolean {
  return rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel);
}

/**
 * A path's real path. One that does not exist (yet), such as a working directory still to be
 * created, takes the real path of the nearest folder above it that does, with the rest as given: so
 * a link or another letter case on the way is resolved before the folder is made.
 */
export function realPath(path: string): string {
  return real(path);
}

const MAX_LINK_STEPS = 40;

/** Reads a symbolic link's raw target, or undefined when `at` is not a link (or does not exist). */
function readSymbolicLink(at: string): string | undefined {
  try {
    if (!lstatSync(at).isSymbolicLink()) return undefined;
    let raw = readlinkSync(at);
    if (process.platform === 'win32' && raw.startsWith('\\\\?\\')) {
      raw = raw.startsWith('\\\\?\\UNC\\') ? `\\\\${raw.slice(8)}` : raw.slice(4);
    }
    return raw;
  } catch {
    return undefined;
  }
}

/**
 * Walks `path` the way the kernel does: each segment in turn, taking `..` as the parent of the real
 * path reached so far (after following any link before it), and following each symbolic link in place
 * (relative targets from the link's real parent directory). Calls `visit` on every step (`step`),
 * every link followed (`link`), and every component stepped up from (`dotdot`), stopping as soon as
 * `visit` returns true. Returns `matched: onLoop` when more than `MAX_LINK_STEPS` links are followed,
 * and `end` (the final walked path, including across dangling links) when it finishes without matching
 * or looping.
 */
function walkPath(
  path: string,
  visit: (step: { at: string; kind: 'step' | 'link' | 'dotdot' }) => boolean,
  o: { onLoop?: boolean; readLink?: (at: string) => string | undefined } = {},
): { matched: boolean; end?: string } {
  const splitParts = (p: string) => p.split(process.platform === 'win32' ? /[\\/]/ : '/').filter((part) => part && part !== '.');
  const readLink = o.readLink ?? readSymbolicLink;
  const resolveAnchor = (raw: string, baseDir: string, relativeParts: (parts: string[]) => { at: string; parts: string[] }) => {
    if (process.platform === 'win32' && /^[a-zA-Z]:(?![\\/])/.test(raw)) {
      // Drive-relative Windows path (e.g. `D:lnk/../bar`): resolve only the drive's current dir so `..` stays uncollapsed.
      const base = resolve(baseDir, raw.slice(0, 2));
      const { root } = parse(base);
      return { at: root, parts: [...splitParts(base.slice(root.length)), ...splitParts(raw.slice(2))] };
    }
    if (isAbsolute(raw)) {
      const { root } = parse(raw);
      // Root-relative Windows path (`\foo` without drive letter or UNC): keep the base directory's drive root.
      const anchor = process.platform === 'win32' && (root === '\\' || root === '/') ? parse(baseDir).root : root;
      return { at: anchor, parts: splitParts(raw.slice(root.length)) };
    }
    return relativeParts(splitParts(raw));
  };
  const cwd = process.cwd();
  const initial = resolveAnchor(path, cwd, (parts) => {
    const { root } = parse(cwd);
    return { at: root, parts: [...splitParts(cwd.slice(root.length)), ...parts] };
  });
  let at = initial.at;
  let queue = initial.parts;
  if (visit({ at, kind: 'step' })) return { matched: true };
  let links = 0;
  let idx = 0;
  while (idx < queue.length) {
    const part = queue[idx++];
    if (part === '..') {
      if (visit({ at, kind: 'dotdot' })) return { matched: true };
      at = dirname(at);
      if (visit({ at, kind: 'step' })) return { matched: true };
      continue;
    }
    at = join(at, part);
    if (visit({ at, kind: 'step' })) return { matched: true };
    const raw = readLink(at);
    if (raw === undefined) continue;
    if (visit({ at, kind: 'link' })) return { matched: true };
    if (++links > MAX_LINK_STEPS) return { matched: o.onLoop ?? false };
    const parent = dirname(at);
    const next = resolveAnchor(raw, parent, (parts) => ({ at: parent, parts }));
    at = next.at;
    queue = [...next.parts, ...queue.slice(idx)];
    idx = 0;
  }
  return { matched: false, end: at };
}

/**
 * The account folders Harness Relay keeps for the CLIs with a sign-in (`SettingsStore.signInHomes()`), and the
 * variable each CLI's home is named in (`AGENT_HOME_ENV`), set as the server starts (`protectSignInFolders()`): every
 * one of those folders is kept from agents (`protectedReads()`), and a CLI's run gets its own account's back
 * (`runProtectedPaths()` in agents/index.ts). Unset (tests), none.
 */
export const signInFolders: { homes?: () => readonly string[]; homeVar?: (p: Provider) => string | undefined } = {};

/**
 * Keeps the account folders `settings` names from every agent from now on, but from each account's own runs
 * (`signInFolders`), and makes the folders there are now, before any run (a sandbox keeps only what exists as it
 * starts). Called once, as the server starts.
 */
export function protectSignInFolders(settings: { signInHomes(): string[]; makeSignInHomes(): void }): void {
  signInFolders.homes = () => settings.signInHomes();
  signInFolders.homeVar = (p) => (isBuiltinProvider(p) ? AGENT_HOME_ENV[p] : undefined);
  settings.makeSignInHomes();
}

/**
 * The paths agents below full access may not read, as their sandboxes take them: the browsers'
 * folders (the desktop app's window's too), Harness Relay's database files and its own temporary
 * folder, Cua's home and the token of the computer beside Harness Relay, in a GitHub codespace the files that hold its tokens (`codespaceSecretDirs`), in WSL2 the
 * Windows folders the desktop app names (`windowsProtectedDirs`), the user's Anthropic config folder
 * (`userAnthropicDir()`) and the account folders Harness Relay keeps (`signInFolders`, or `signInHomes`: only those it
 * made, `SettingsStore.isAccountFolder()`), that exist
 * now (a sandbox may refuse to start for a path that does not), each also by its real path when that
 * differs. None on Windows, where Claude Code and Grok have no sandbox to enforce
 * them.
 */
export function protectedReads(
  o: {
    platform?: NodeJS.Platform;
    home?: string;
    dataDir?: string;
    env?: NodeJS.ProcessEnv;
    codespaceDir?: string;
    projectInputDenials?: readonly string[];
    /** Whether this run is an Ask-the-Lead run with user uploads (`workspaceAskUploadsAllowed`). */
    allowWorkspaceAskAttachments?: boolean;
    /** The token of the computer beside Harness Relay (`RELAY_COMPUTER_TOKEN_FILE`); default: this server's. */
    computerTokenFile?: string;
    /** The account folders Harness Relay keeps; default: the server's (`signInFolders`). */
    signInHomes?: readonly string[];
  } = {},
): string[] {
  const platform = o.platform ?? process.platform;
  if (platform === 'win32') return [];
  const computerToken = 'computerTokenFile' in o ? o.computerTokenFile : CONFIG.computer?.tokenFile;
  const relay = [
    ...relayDatabaseFiles(o.dataDir, o.env),
    relayTmpDir(o.dataDir),
    relayBrowserDir(o.dataDir),
    relayRollbackDir(o.dataDir),
    cuaHomeDir(o.env, o.home),
    // With it anything could drive the computer around the computer tools, as with Cua's home.
    ...(computerToken ? [computerToken] : []),
    ...(o.projectInputDenials?.length ? o.projectInputDenials : [projectInputsRoot(o.dataDir)]),
    ...(o.allowWorkspaceAskAttachments ? [] : [workspaceAskAttachmentsRoot(o.dataDir)]),
    projectAskAttachmentsRoot(o.dataDir),
    shareIntakeRoot(o.dataDir),
  ];
  const codespace = platform === 'linux' ? codespaceSecretDirs(o.env, o.home, o.codespaceDir) : [];
  // Where $XDG_CONFIG_HOME is, from the environment given ('' when it names none: undefined would be the server's).
  const xdgConfig = (o.env ?? process.env).XDG_CONFIG_HOME ?? '';
  const windows = platform === 'linux' ? windowsProtectedDirs(o.env) : [];
  // The sign-ins of Anthropic's profiles, which no other account's run, other CLI or job reads (an Anthropic key
  // in the environment is withheld from them alike); and every account's folder, of which a CLI's run gets its
  // own back (`runProtectedPaths()`). Only those Harness Relay made (`SettingsStore.isAccountFolder()`).
  const anthropic = userAnthropicDir(o.env, o.home);
  const accounts = o.signInHomes ?? signInFolders.homes?.() ?? [];
  const paths = [
    ...browserDataDirs(platform, o.home, xdgConfig),
    ...appBrowserDirs(o.env),
    ...appRollbackDirs(o.env),
    ...relay,
    ...codespace,
    ...windows,
    anthropic,
    ...accounts,
  ].filter((p) => existsSync(p));
  return [...new Set(paths.flatMap((p) => [p, real(p)]))];
}

/**
 * The user's Anthropic config folder (`ANTHROPIC_CONFIG_DIR`, else `$XDG_CONFIG_HOME/anthropic`, else
 * `~/.config/anthropic`; a relative value, a folder for each working directory, not counted), where
 * Claude Code and Anthropic's `ant` keep the profiles they sign in with (`ant auth login`, a Console
 * sign-in) and their tokens: kept from every agent below full access (`protectedReads()`), as Claude
 * Code's own sandbox keeps it from its commands, but only the folder its `ANTHROPIC_CONFIG_DIR` names,
 * which for a Claude Code home of Harness Relay's own is that home's (`SettingsStore.env()`). `env`: the server's.
 */
export function userAnthropicDir(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  const named = (v?: string) => (v?.trim() && isAbsolute(v.trim()) ? v.trim() : undefined);
  const xdg = named(env.XDG_CONFIG_HOME);
  return named(env.ANTHROPIC_CONFIG_DIR) ?? (xdg ? join(xdg, 'anthropic') : join(home, '.config', 'anthropic'));
}

/**
 * Cua's home (`CUA_HOME`, else `~/.cua`): its computers' state and tokens, with which anything could drive the
 * chats' computers around the computer tools (`src/server/computer/cua.ts`, `cuaHome()`, which this follows).
 */
export function cuaHomeDir(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  return env.CUA_HOME?.trim() || join(home, '.cua');
}

/** Whether two paths are the same, or one is inside the other (real paths). */
export function overlaps(a: string, b: string): boolean {
  const x = real(resolve(a));
  const y = real(resolve(b));
  return within(x, y) || within(y, x);
}

/**
 * In WSL, a folder on a Windows drive (`wslDrives()`): its device and file ID, the same however it is
 * spelled. Windows finds a folder there in any letter case and by its 8.3 short name, which a real path
 * keeps as given: on GitHub's runner (2 December 2026) `/mnt/c/Users/runneradmin/AppData`,
 * `/mnt/c/users/runneradmin/appdata` and `/mnt/c/USERS/runneradmin/APPDATA` had one inode, and its
 * temporary folder was `C:\Users\RUNNER~1\AppData\Local\Temp`. Undefined for a path anywhere else
 * (where a spelling is the folder's own) or one that does not exist.
 */
export function driveFolderId(path: string, drives: readonly string[] = wslDrives()): string | undefined {
  if (!drives.length || !onWindowsDrive(path, drives)) return undefined;
  try {
    // As big integers: an NTFS file ID may not fit a number whole.
    const s = statSync(path, { bigint: true });
    return `${s.dev}:${s.ino}`;
  } catch {
    return undefined;
  }
}

/** `folderId`, each path asked once: a check walks the same folders above its paths again and again (9P, about a millisecond each). */
function onceEach(folderId: (path: string) => string | undefined): (path: string) => string | undefined {
  const known = new Map<string, string | undefined>();
  return (path) => {
    if (!known.has(path)) known.set(path, folderId(path));
    return known.get(path);
  };
}

/**
 * A folder on a Windows drive as one key however it is spelled: its identity (`folderId`) when it
 * exists, else the nearest folder above it that does, followed by the rest in lower case (Windows'
 * letter case is no part of a name there, and only what exists has a short name). Undefined off the
 * drives.
 */
function folderKey(path: string, folderId: (path: string) => string | undefined): string | undefined {
  const rest: string[] = [];
  for (let p = path; ; p = dirname(p)) {
    const id = folderId(p);
    if (id !== undefined) return rest.length ? `${id}/${rest.reverse().join('/').toLowerCase()}` : id;
    if (dirname(p) === p) return undefined;
    rest.push(basename(p));
  }
}

/**
 * Whether `path` is `dir` or inside it (real paths, letter case as the file system gives it). On a
 * Windows drive in WSL, also when it is so under another spelling: by the folders' keys (`folderKey`,
 * from `folderId`, `driveFolderId`), also for a folder not made yet, `dir`'s compared with `path`'s and
 * each folder's above it.
 */
function within(path: string, dir: string, folderId: (path: string) => string | undefined = driveFolderId): boolean {
  const rel = relative(dir, path);
  if (rel === '' || !isOutsideRel(rel)) return true;
  const id = onceEach(folderId);
  const target = folderKey(dir, id);
  if (target === undefined) return false;
  for (let p = path; ; p = dirname(p)) {
    if (folderKey(p, id) === target) return true;
    if (dirname(p) === p) return false;
  }
}

/** Where voice input keeps its models and engine: the folder `RELAY_VOICE_DIR` names, else `voice` in the data folder. */
export function voiceFolder(dataDir = DATA_DIR): string {
  return CONFIG.voiceDir ?? join(dataDir, 'voice');
}

/**
 * Where Harness Relay installs its managed local Ollama runtime and models (`ollama.ts`): `ollama`
 * in the data folder. It holds the unsandboxed `ollama` binary, so it is one of the folders that
 * agents below full access cannot edit (`agentFolders`).
 */
export function ollamaFolder(dataDir = DATA_DIR): string {
  return join(dataDir, 'ollama');
}

/**
 * Where Harness Relay installs its managed System 1 decision-model runtime (`decisionSetup.ts`):
 * `decision-model` in the data folder. It holds the unsandboxed `ollaya` binary, so it is one of
 * the folders that agents below full access cannot edit (`agentFolders`).
 */
export function decisionModelFolder(dataDir = DATA_DIR): string {
  return join(dataDir, 'decision-model');
}

/**
 * Where Harness Relay installs its managed Linux Chromium binary (`browser/install.ts`):
 * `browser-runtime` in the data folder. It holds the unsandboxed browser executable, so it is one of
 * the folders that agents below full access cannot edit (`agentFolders`).
 */
export function managedBrowserFolder(dataDir = DATA_DIR): string {
  return join(dataDir, 'browser-runtime');
}

/**
 * Where the CLIs Harness Relay installs from Settings go (`cliInstall.ts`), each in a folder of its
 * own: `clis/<provider>` in the data folder. It holds their programs, so it is one of the folders that
 * decide how the agents run (`agentFolders`).
 */
export function cliFolder(dataDir = DATA_DIR): string {
  return join(dataDir, 'clis');
}

/**
 * Why agents below full access may not work in `cwd`, or undefined when they may: it holds Harness
 * Relay's folder or its data folder (an agent could then change its code or its database), or it is
 * inside Harness Relay's folder, outside its data folder (its code). A folder inside the data folder,
 * as the worktrees of parallel mode are, is fine: the database is not in it. Voice input's folder
 * (`voiceFolder`) is not, wherever it is: neither it, a folder in it nor one that holds it, since
 * Harness Relay runs the engine there outside any sandbox.
 */
export function relayFolderOverlap(
  cwd: string,
  roots: { install?: string; data?: string; voice?: string } = {},
): 'install' | 'data' | 'voice' | undefined {
  const dir = real(resolve(cwd));
  const install = real(roots.install ?? RELAY_ROOT);
  const data = real(roots.data ?? DATA_DIR);
  const voice = roots.voice ?? voiceFolder(roots.data ?? DATA_DIR);
  if (within(data, dir)) return 'data';
  if (overlaps(voice, dir)) return 'voice';
  if (within(install, dir)) return 'install';
  if (within(dir, install) && !within(dir, data)) return 'install';
  return undefined;
}

/**
 * A command as the CLI is started: where it was found (as given, or the first match on the PATH) and
 * its real path, when it exists.
 */
export function commandPaths(bin: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string[] {
  // On Windows a command is found by its extensions too (`claude.exe`, `codex.cmd`).
  const exts = platform === 'win32' ? ['', ...(env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)] : [''];
  const found = (
    /[\\/]/.test(bin)
      ? [bin]
      : (platform === 'win32' ? (env.PATH ?? '').split(delimiter).filter(Boolean) : searchDirs(env.PATH ?? '')).map((dir) => join(dir, bin))
  ).flatMap((p) => exts.map((ext) => p + ext));
  const at = found.find((p) => existsSync(p) && statSync(p).isFile());
  return at ? [...new Set([resolve(at), real(at)])] : [];
}

/** Where the folders that decide how the agents run are (`agentFolders`). */
export interface AgentFolderOptions {
  home?: string;
  env?: NodeJS.ProcessEnv;
  /** The CLIs' own folder Harness Relay gives them. */
  agentHome?: string;
  /** The folder of the CLIs' homes of the accounts besides each one's default (`SettingsStore.accountsDir`). */
  accountsDir?: string;
  /**
   * The folders the CLIs' own folder was in before, which may still hold the accounts' folders it had there: not
   * among `agentFolders()`, refused only in a working directory that holds one (or a link on the way to it), while it
   * is there (a project inside it is fine, unless it is one of `signInHomes`).
   */
  formerAgentHomes?: string[];
  /**
   * The account folders Harness Relay keeps (`SettingsStore.signInHomes()`): refused when held, entered, or reached
   * through a link in the working directory, including those left in a former CLIs' own folder.
   */
  signInHomes?: string[];
  bins?: string[];
  /** Harness Relay's data folder (`DATA_DIR` by default), for managed runtimes (`clis`, `ollama`, `decision-model`, `browser-runtime`). */
  dataDir?: string;
  /** The folder of the CLIs Harness Relay installed (`cliFolder`, the data folder's by default). */
  clis?: string;
  /** How a folder is told from its spelling: `driveFolderId` (Windows drives in WSL) unless given. */
  folderId?: (path: string) => string | undefined;
}

/**
 * The folders that decide how the agents run, outside any project: each CLI's own folder (its
 * settings, hooks, MCP servers and, for Codex and Grok, its program; for Cursor its config folder and
 * `~/.cursor`, where its hooks and MCP servers stay; for Antigravity its `.gemini` folder; for Muse
 * Code its XDG config and data folders), Claude
 * Code's `~/.claude.json`,
 * the CLIs' own folder Harness Relay gives them (`agentHome`), the folder of the other accounts' homes
 * (`accountsDir`), the folder of the CLIs Harness Relay installed (`clis`), and the folders their
 * programs are in (`bins`, from `commandPaths`).
 */
export function agentFolders(o: AgentFolderOptions = {}): string[] {
  const home = o.home ?? homedir();
  const env = o.env ?? process.env;
  return [
    env.CLAUDE_CONFIG_DIR || join(home, '.claude'),
    join(home, '.claude.json'),
    env.CODEX_HOME || join(home, '.codex'),
    env.GROK_HOME || join(home, '.grok'),
    // Cursor's config folder as it finds it (`cursorConfigDir`); ~/.cursor, where its hooks and MCP
    // servers stay; and where it keeps its sign-in on Linux (`$XDG_CONFIG_HOME/cursor`, else
    // ~/.config/cursor) and Windows (`%APPDATA%\Cursor`).
    ...new Set([
      env.CURSOR_CONFIG_DIR || (env.XDG_CONFIG_HOME ? join(env.XDG_CONFIG_HOME, 'cursor') : join(home, '.cursor')),
      join(home, '.cursor'),
      env.XDG_CONFIG_HOME ? join(env.XDG_CONFIG_HOME, 'cursor') : join(home, '.config', 'cursor'),
      // On Windows, its sign-in is in %APPDATA%\Cursor.
      ...(env.APPDATA ? [join(env.APPDATA, 'Cursor')] : []),
    ]),
    // Antigravity's `.gemini` folder (its settings, hooks, MCP servers, plugins, conversations), the
    // account's (`ANTIGRAVITY_HOME_ENV`) and the user's own.
    ...new Set([join(env[ANTIGRAVITY_HOME_ENV] || home, '.gemini'), join(home, '.gemini')]),
    // Copilot's home (its settings, sign-in state, sessions, hooks, MCP servers), the account's and the user's own.
    ...new Set([env.COPILOT_HOME || join(home, '.copilot'), join(home, '.copilot')]),
    // Muse Code's config and data folders (its settings, sign-in, hooks, MCP servers, plugins, sessions),
    // the account's (`MUSE_HOME_ENV`) and the user's own (XDG folders, on every system).
    ...new Set([
      ...(env[MUSE_HOME_ENV] ? [join(env[MUSE_HOME_ENV], 'config', 'muse'), join(env[MUSE_HOME_ENV], 'data', 'muse')] : []),
      join(env.XDG_CONFIG_HOME || join(home, '.config'), 'muse'),
      join(env.XDG_DATA_HOME || join(home, '.local', 'share'), 'muse'),
    ]),
    ...(o.agentHome ? [o.agentHome] : []),
    ...(o.accountsDir && o.accountsDir !== o.agentHome ? [o.accountsDir] : []),
    o.clis ?? cliFolder(o.dataDir),
    ollamaFolder(o.dataDir),
    decisionModelFolder(o.dataDir),
    managedBrowserFolder(o.dataDir),
    ...(o.bins ?? []).map((bin) => dirname(bin)),
    ...appRollbackDirs(env),
    // In WSL2, the Windows folders the desktop app names: also the Windows home, which holds AppData.
    ...windowsProtectedDirs(env),
  ];
}

/**
 * Whether a run with write access to `dir` (a real path) can move or redirect `target`, or (when
 * `inside` is true) is working inside `target`: `target`'s real or walked path (including across
 * dangling links) is inside `dir`, `target` reaches a symbolic link (or a `..` step) whose parent
 * directory is inside `dir`, or (`inside`) `dir` is inside `target`'s real or walked path.
 */
function pathMatchesDir(
  target: string,
  dir: string,
  id: (path: string) => string | undefined,
  readLink: (at: string) => string | undefined,
  inside: boolean,
): boolean {
  const realTarget = real(target);
  if (within(realTarget, dir, id) || (inside && within(dir, realTarget, id))) return true;
  const walked = walkPath(target, ({ at, kind }) => kind !== 'step' && within(real(dirname(at)), dir, id), {
    onLoop: false,
    readLink,
  });
  if (walked.matched) return true;
  if (walked.end === undefined) return false;
  const realEnd = real(walked.end);
  return within(realEnd, dir, id) || (inside && within(dir, realEnd, id));
}

/**
 * The folder `cwd` holds, is inside, or has a link on the way to, that decides how the agents run,
 * with whether it is a former CLIs' own folder (or an account folder left from one), or undefined:
 * the home folder when `cwd` holds it or a link on the way to it (a project inside it is fine), any
 * of `agentFolders` when `cwd` holds it, is inside it, or holds a link on the way to it, any
 * existing former CLIs' own folder when `cwd` holds it or a link on the way to it, and any recorded
 * account folder (`signInHomes`) when `cwd` holds it, is inside it, or holds a link on the way to
 * it. On a Windows drive in WSL, under any spelling of either (`within`).
 */
export function agentFolderMatch(cwd: string, o: AgentFolderOptions = {}): { folder: string; former: boolean } | undefined {
  const dir = real(resolve(cwd));
  const home = o.home ?? homedir();
  // Each folder's identity and symlink status asked once for the whole check.
  const id = onceEach(o.folderId ?? driveFolderId);
  const links = new Map<string, string | undefined>();
  const readLink = (at: string) => {
    if (!links.has(at)) links.set(at, readSymbolicLink(at));
    return links.get(at);
  };
  if (pathMatchesDir(home, dir, id, readLink, false)) return { folder: home, former: false };
  const folder = agentFolders(o).find((f) => pathMatchesDir(f, dir, id, readLink, true));
  if (folder) return { folder, former: false };
  const former = (o.formerAgentHomes ?? []).find((f) => existsSync(f) && pathMatchesDir(f, dir, id, readLink, false));
  if (former) return { folder: former, former: true };
  const account = (o.signInHomes ?? []).find((f) => pathMatchesDir(f, dir, id, readLink, true));
  if (account) {
    const currentRoots = [o.agentHome, o.accountsDir].filter((r): r is string => Boolean(r)).map((r) => real(resolve(r)));
    const parent = real(dirname(resolve(account)));
    return { folder: account, former: !currentRoots.some((r) => within(parent, r, id) && within(r, parent, id)) };
  }
  return undefined;
}

/**
 * The folder `cwd` holds, is inside, or has a link on the way to, that decides how the agents run,
 * or undefined (`agentFolderMatch`).
 */
export function agentFolderOverlap(cwd: string, o: AgentFolderOptions = {}): string | undefined {
  return agentFolderMatch(cwd, o)?.folder;
}

/**
 * `agentFolderOverlap`'s options from Harness Relay's settings: the CLIs' own folder it gives them,
 * the folder of the other accounts' homes, the folders the CLIs' own folder was in before (each may still hold the
 * accounts' folders it had there, kept from runs, which edit mode in a folder that holds it could move out of
 * reach), every recorded account folder (`signInHomes`, so working inside one left in a former folder is also
 * refused), and where each CLI's program is, as it starts them.
 */
export function agentFolderOptions(settings: {
  agentHome: string;
  accountsDir: string;
  formerAgentHomes(): string[];
  signInHomes(): string[];
  bin(p: Provider): string;
  env(p: Provider): NodeJS.ProcessEnv;
}): { agentHome?: string; accountsDir: string; formerAgentHomes: string[]; signInHomes: string[]; bins: string[] } {
  return {
    ...(settings.agentHome ? { agentHome: settings.agentHome } : {}),
    accountsDir: settings.accountsDir,
    formerAgentHomes: settings.formerAgentHomes(),
    signInHomes: settings.signInHomes(),
    bins: PROVIDERS.flatMap((p) => commandPaths(settings.bin(p), settings.env(p))),
  };
}

/**
 * Refuses edit mode in a working directory that holds Harness Relay itself (`relayFolderOverlap`) or
 * what decides how the agents run (`agentFolderOverlap`): agents change files there without asking.
 * Read-only asks before writing (Codex cannot write at all), and every sandbox keeps the database
 * from being read or written.
 */
export function relayFolderRefusal(
  settings: { permission: string; cwd: string; extraCwds?: readonly string[] },
  o: AgentFolderOptions = {},
): string | undefined {
  if (settings.permission !== 'edit') return undefined;
  for (const cwd of [settings.cwd, ...(settings.extraCwds ?? [])]) {
    const overlap = relayFolderOverlap(cwd);
    if (overlap === 'voice') return t().cwdHoldsVoice(cwd, voiceFolder(), Boolean(CONFIG.voiceDir));
    if (overlap) return t().cwdIsRelay(cwd);
    const match = agentFolderMatch(cwd, o);
    if (match) return match.former ? t().cwdHoldsFormerAgents(cwd, match.folder) : t().cwdHoldsAgents(cwd, match.folder);
  }
  return undefined;
}

/**
 * A protected path whose name has `*`, `?` or `[`, which the sandboxes read as a pattern, so that it
 * may not be protected: none, or the first such.
 */
export function patternPath(paths: readonly string[]): string | undefined {
  return paths.find((p) => /[*?[]/.test(p));
}

/** The temp folders every sandbox lets its commands write in. */
export function tempFolders(): string[] {
  return [...new Set([tmpdir(), '/tmp', '/var/tmp', '/private/tmp', '/private/var/tmp', '/private/var/folders'].map(real))];
}

/** Whether `path` is in a temp folder, where a sandboxed agent could write (never on Windows, which has no such sandbox). */
export function dirInTemp(path: string): boolean {
  const dir = real(path);
  return process.platform !== 'win32' && tempFolders().some((t) => within(dir, t));
}

/**
 * Whether a run could change where `path` leads: the folder it leads to is in a temp folder (`inTemp`), or a folder on
 * the way is, walking each segment and link the way the kernel does (taking `..` as the parent of the real path reached
 * so far), so that a link in a temp folder (which any run can replace, wherever it points) counts however it is reached.
 * A chain of links too long to follow counts too.
 */
export function pathThroughTemp(path: string, inTemp: (path: string) => boolean = dirInTemp): boolean {
  if (process.platform === 'win32') return false;
  return walkPath(path, ({ at, kind }) => kind === 'step' && inTemp(at), { onLoop: true }).matched;
}

/**
 * What to say of a CLIs' own folder, now (`former` false) or one it has been in, that a run could change (in a temp
 * folder, or reached through one: `pathThroughTemp()`), or undefined. Any run may write there, so it could move the
 * folder that holds the account folders, with their sign-ins, away from the paths their sandboxes keep, or put a link
 * or a CLI's settings (its hooks, which some CLIs run outside their sandbox) at an account's path. Warned about in the
 * server's log as it starts and when the folder is set, as the data folder is (the tests keep theirs there).
 */
export function agentHomeInTemp(dir: string, former = false): string | undefined {
  if (!dir || !pathThroughTemp(dir)) return undefined;
  return former
    ? `[settings] ${dir}, a folder the CLIs' own folder was in, is in a temp folder or reached through one, which agents' sandboxes may write in, and may still hold its accounts' folders, with their sign-ins: delete it, or move it elsewhere.`
    : `[settings] The CLIs' own folder ${dir} is in a temp folder or reached through one, which agents' sandboxes may write in: any run could then move its accounts' folders, with their sign-ins, out of reach of the rules that keep them, or put settings there that a CLI runs outside its sandbox. Choose a folder elsewhere.`;
}

/**
 * What to say in the server's log of the CLIs' own folder and of the folders it was in before that are still there
 * (`agentHomeInTemp()`): as the server starts, and as the folder is set (when the one just left may be such).
 */
export function agentHomeWarnings(settings: { agentHome: string; formerAgentHomes(): string[] }): string[] {
  return [
    agentHomeInTemp(settings.agentHome),
    ...settings
      .formerAgentHomes()
      .filter((dir) => existsSync(dir))
      .map((dir) => agentHomeInTemp(dir, true)),
  ].filter((said): said is string => said !== undefined);
}

/** Whether Harness Relay's data folder is in a temp folder, where a sandboxed agent could write its database. */
export function dataDirInTemp(dataDir = DATA_DIR): boolean {
  return dirInTemp(dataDir);
}

/**
 * Why the server may not start with `RELAY_VOICE_DIR` set to `dir`, or undefined: in a temp folder a
 * sandboxed agent could replace the voice engine, which Harness Relay runs outside any sandbox. (The
 * data folder there is only warned about, as the tests keep theirs there; a voice folder is chosen.)
 */
export function voiceDirProblem(dir = CONFIG.voiceDir): string | undefined {
  if (!dir || !dirInTemp(dir)) return undefined;
  return `RELAY_VOICE_DIR=${dir} is in a temp folder, which agents' sandboxes may write in, and the voice engine there runs outside any sandbox: choose a folder elsewhere.`;
}
