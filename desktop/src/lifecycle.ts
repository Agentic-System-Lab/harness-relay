/**
 * The desktop app's decisions that don't need Electron, kept apart from main.ts so they can be
 * tested: what opening the app again does, when a stopped server is worth a notification, which
 * address the browser opens, and how the app is started at login.
 */
import { copyFileSync, existsSync, readdirSync } from 'node:fs';
import { join, win32 as winPath } from 'node:path';
import type { ServerState } from './supervisor';

/** Passed when the app is started at login (Windows, Linux): it then does not open the browser. */
export const HIDDEN_ARG = '--hidden';

const FORBIDDEN_DEBUG_ARG = /^--(?:remote-debugging-(?:port|pipe)|remote-allow-origins|inspect(?:-brk|-port)?|js-flags)(?:=|$)/i;

/**
 * Whether process arguments include a Chromium/Node remote-debugging or JS-inspection flag.
 * Electron fuses block Node's `--inspect*` but do NOT block Chromium's `--remote-debugging-port`/`pipe`,
 * which would expose CDP on the signed-in Harness Relay window to any local process.
 */
export function hasForbiddenDebugArg(argv: readonly string[]): boolean {
  return argv.some((arg) => FORBIDDEN_DEBUG_ARG.test(arg));
}

/** Whether this start is one at login (macOS says so itself; elsewhere the login item passes HIDDEN_ARG). */
export function startedAtLogin(argv: readonly string[], platform: NodeJS.Platform, wasOpenedAtLogin: boolean): boolean {
  return argv.includes(HIDDEN_ARG) || (platform === 'darwin' && wasOpenedAtLogin);
}

export interface DefaultOpenAtLoginDecision {
  /** Whether startup should call the OS login-item / XDG autostart API to enable "Open at login". */
  enableInOs: boolean;
  /** Whether `openAtLoginInitialized: true` should be persisted in `desktop.json`. */
  persistInitialized: boolean;
}

/**
 * Decides the desktop app's one-time startup default for "Open at login"
 * (mirrored formally in `bend/install_lifecycle.bend` as `desktop_default_open_at_login`):
 * - Once `initialized` is `true` in `desktop.json`, never re-enable "Open at login" (respects opt-out
 *   in the tray menu or OS settings).
 * - If the OS already has "Open at login" enabled (`currentlyOn`), do not rewrite the OS entry;
 *   record `openAtLoginInitialized: true` so a later turn-off sticks.
 * - If this is an upgraded existing install (`hasExistingInstall`), keep the user's current OS state
 *   without forcing autostart on, and record `openAtLoginInitialized: true`.
 * - On a fresh desktop install (`!initialized && !currentlyOn && !hasExistingInstall`), enable
 *   "Open at login" in the OS and record `openAtLoginInitialized: true`.
 */
export function resolveDefaultOpenAtLogin(o: {
  initialized: boolean;
  currentlyOn: boolean;
  hasExistingInstall: boolean;
}): DefaultOpenAtLoginDecision {
  if (o.initialized) return { enableInOs: false, persistInitialized: false };
  if (o.currentlyOn || o.hasExistingInstall) return { enableInOs: false, persistInitialized: true };
  return { enableInOs: true, persistInitialized: true };
}

/**
 * Resolves the post-OS-call outcome of `resolveDefaultOpenAtLogin()`
 * (mirrored formally in `bend/install_lifecycle.bend` as `desktop_default_open_at_login_outcome`):
 * if enabling "Open at login" in the OS failed (`enableOk === false`), do not persist
 * `openAtLoginInitialized: true` so a later startup can retry or honor an explicit menu toggle.
 */
export function finalizeDefaultOpenAtLogin(decision: DefaultOpenAtLoginDecision, enableOk: boolean): DefaultOpenAtLoginDecision {
  if (decision.enableInOs && !enableOk) return { enableInOs: false, persistInitialized: false };
  return decision;
}

/** The program and arguments that start the app (unpackaged, Electron needs the app's folder). */
export function launchCommand(o: { execPath: string; appImage?: string; packaged: boolean; appPath: string }): string[] {
  // An AppImage runs from a temporary mount: its own file is in $APPIMAGE.
  const exe = o.appImage || o.execPath;
  return o.packaged ? [exe] : [exe, o.appPath];
}

/**
 * What opening the app again does (the second instance on Windows and Linux, `activate` on macOS,
 * a click on the Dock icon): show the chat's window, start a stopped server (then show it), or
 * nothing while the server starts or stops.
 */
export function reopenAction(state: ServerState['kind']): 'open' | 'start' | 'none' {
  if (state === 'running') return 'open';
  if (state === 'stopped') return 'start';
  return 'none';
}

/**
 * Where a link or a navigation in the chat's window goes: pages of the server stay in the app (its
 * file downloads and attachments too, which need its sign-in), web pages and mail go to the default
 * browser, anything else (`file:`, `javascript:`…) nowhere.
 */
export function linkAction(url: string, serverUrl: string): 'in-app' | 'external' | 'deny' {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return 'deny';
  }
  if (target.origin === new URL(serverUrl).origin) return 'in-app';
  return ['http:', 'https:', 'mailto:'].includes(target.protocol) ? 'external' : 'deny';
}

/**
 * Whether the chat's window may use something the page asks for: only the server's own pages, and
 * only the microphone (voice input, no camera), writing to the clipboard (the copy buttons), full
 * screen (a video's own button) and notifications (Settings → Notifications: agents finished or need you).
 */
export function permissionAllowed(
  permission: string,
  requestingUrl: string | undefined,
  serverUrl: string,
  mediaTypes: readonly string[] = [],
): boolean {
  if (!requestingUrl || linkAction(requestingUrl, serverUrl) !== 'in-app') return false;
  if (permission === 'media') return mediaTypes.length > 0 && mediaTypes.every((type) => type === 'audio');
  return (
    permission === 'display-capture' ||
    permission === 'clipboard-sanitized-write' ||
    permission === 'fullscreen' ||
    permission === 'notifications'
  );
}

/**
 * What a `getDisplayMedia` request from the chat's window may capture: only the server's own pages;
 * macOS and Windows support Electron's system audio loopback alongside video (`'loopback'`), while
 * Linux has no Electron loopback so it captures video only (`'video-only'`).
 */
export function displayMediaDecision(
  requestingUrl: string | undefined,
  serverUrl: string | undefined,
  platform: NodeJS.Platform,
): 'loopback' | 'video-only' | 'deny' {
  if (!serverUrl || !requestingUrl || linkAction(requestingUrl, serverUrl) !== 'in-app') return 'deny';
  if (platform === 'darwin' || platform === 'win32') return 'loopback';
  return platform === 'linux' ? 'video-only' : 'deny';
}

/**
 * Electron's permission check (asked without a request, such as before listing the microphones): a
 * check for media that names no kind counts as one for the microphone, the only kind ever allowed.
 */
export function permissionChecked(
  permission: string,
  origin: string | undefined,
  serverUrl: string | undefined,
  mediaType?: string,
): boolean {
  return !!serverUrl && permissionAllowed(permission, origin, serverUrl, mediaType ? [mediaType] : ['audio']);
}

/** What a window's page may open: the parts of Electron's WebContents that `guardContents` uses. */
export interface GuardedContents {
  setWindowOpenHandler(
    handler: (details: { url: string }) => { action: 'allow'; overrideBrowserWindowOptions?: object } | { action: 'deny' },
  ): void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  on(event: string, listener: (...args: any[]) => void): unknown;
}

/**
 * Keeps a window's pages on the server (`serverUrl()`, undefined while it does not run): a link to
 * another web page or a mail address opens in the default browser, one of the server's own (a file,
 * an attachment) in a window of the app, guarded the same way, and anything else nowhere. Covers new
 * windows, navigations and redirects.
 */
export function guardContents(
  contents: GuardedContents,
  o: { serverUrl: () => string | undefined; openExternal: (url: string) => void; windowOptions: () => object },
): void {
  const target = (url: string) => {
    const server = o.serverUrl();
    return server ? linkAction(url, server) : 'deny';
  };
  contents.setWindowOpenHandler(({ url }) => {
    const action = target(url);
    if (action === 'in-app') return { action: 'allow', overrideBrowserWindowOptions: o.windowOptions() };
    if (action === 'external') o.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('did-create-window', (child: { webContents: GuardedContents }) => guardContents(child.webContents, o));
  const stay = (event: { preventDefault: () => void }, url: string) => {
    const action = target(url);
    if (action === 'in-app') return;
    event.preventDefault();
    if (action === 'external') o.openExternal(url);
  };
  contents.on('will-navigate', stay);
  contents.on(
    'will-redirect',
    (event: { isMainFrame?: boolean; frame?: { url: string } | null; preventDefault: () => void }, url: string) => {
      if (event.isMainFrame !== false) return stay(event, url);
      // Keep redirects within an embedded app's origin. A subframe cannot launch the system browser.
      try {
        if (event.frame && new URL(url).origin === new URL(event.frame.url).origin) return;
      } catch {
        /* unknown frame */
      }
      event.preventDefault();
    },
  );
}

/**
 * Whether a change of the server's state deserves a notification: it stopped by itself after it
 * ran. A server that could not start gets a dialog instead, and a stop the user asked for nothing.
 */
export function crashNotice(before: ServerState, after: ServerState, quitting: boolean): boolean {
  return !quitting && before.kind === 'running' && after.kind === 'stopped' && after.error?.kind === 'exited';
}

/**
 * The address to open the chat at: the sign-in link the server gave, when it is one for this
 * server (the app opens nothing else), else the server's address.
 */
export function chatAddress(serverUrl: string, link: string | undefined): string {
  return link && link.startsWith(`${serverUrl}/#`) ? link : serverUrl;
}

/**
 * The tailnet name the server should answer to: the one Tailscale reports now (also before it has
 * connected, when it already knows it), else the last one seen.
 */
export function tailnetName(reported: string | undefined, remembered: string | undefined): string | undefined {
  return reported || remembered || undefined;
}

/** Whether the running server must restart to answer to `dnsName` (RELAY_ALLOWED_HOSTS is read at start). */
export function needsRestartFor(dnsName: string, allowedHosts: readonly string[] | undefined): boolean {
  return allowedHosts !== undefined && !allowedHosts.includes(dnsName.toLowerCase());
}

/**
 * The icon path passed to Electron's `BrowserWindow` on each platform:
 * - macOS: undefined (the `.app` bundle's `icon.icns` is used; per-window icon is not set);
 * - Windows: the native multi-resolution `icon.ico` on disk outside `app.asar` (Win32 `LoadImageW`
 *   cannot read inside an `.asar` archive), falling back to `app.png` if missing;
 * - Linux: `app.png` inside the app folder.
 */
export function windowIconPath(o: {
  platform: NodeJS.Platform;
  packaged: boolean;
  appPath: string;
  resourcesPath: string;
  exists?: (path: string) => boolean;
}): string | undefined {
  if (o.platform === 'darwin') return undefined;
  const png = join(o.appPath, 'icons', 'app.png');
  if (o.platform === 'win32') {
    const check = o.exists ?? existsSync;
    const ico = o.packaged ? join(o.resourcesPath, 'icon.ico') : join(o.appPath, '..', 'resources', 'icon.ico');
    return check(ico) ? ico : png;
  }
  return png;
}

/** The tray icon path and whether macOS should treat it as a template image. */
export function trayIconPath(o: { platform: NodeJS.Platform; appPath: string }): { path: string; template: boolean } {
  const mac = o.platform === 'darwin';
  return { path: join(o.appPath, 'icons', mac ? 'trayTemplate.png' : 'tray.png'), template: mac };
}

export type ShortcutIconSource = 'versioned-ico' | 'static-ico' | 'app-exe';

/**
 * Selects which icon file a Windows shortcut should reference (mirrored by `bend/desktop_icons.bend`):
 * - `'versioned-ico'`: a fresh per-install `resources/icon-<version>-<token>.ico` copy so Windows
 *   Explorer's `(IconLocationPath, IconIndex)` icon cache cannot serve a stale/blank cached entry;
 * - `'static-ico'`: `resources/icon.ico` if creating the versioned copy failed;
 * - `'app-exe'`: `Harness Relay.exe` only when `resources/icon.ico` is unavailable.
 */
export function shortcutIconSource(o: { hasResourcesIco: boolean; versionedCopyOk: boolean }): ShortcutIconSource {
  if (!o.hasResourcesIco) return 'app-exe';
  return o.versionedCopyOk ? 'versioned-ico' : 'static-ico';
}

export type ShortcutRepairAction = 'skip' | 'ok' | 'repair';

/**
 * Pure decision gate for runtime Windows shortcut self-healing (mirrored by `bend/desktop_icons.bend`):
 * - `'skip'` when the shortcut does not exist (never recreates a deleted shortcut) or does not
 *   belong to Harness Relay (never hijacks an unrelated shortcut);
 * - `'ok'` when target, icon (an existing `.ico` matching the fresh icon at index 0), and AUMI match;
 * - `'repair'` when an existing Harness Relay shortcut has a stale/retargeted exe path, points at an
 *   `.exe` or missing/outdated icon, or has a mismatched AppUserModelID.
 */
export function shortcutRepairAction(o: {
  exists: boolean;
  owned: boolean;
  targetMatches: boolean;
  iconIsFreshIco: boolean;
  aumiMatches: boolean;
}): ShortcutRepairAction {
  if (!o.exists || !o.owned) return 'skip';
  if (o.targetMatches && o.iconIsFreshIco && o.aumiMatches) return 'ok';
  return 'repair';
}

export interface WindowsShortcutDetails {
  target?: string;
  icon?: string;
  iconIndex?: number;
  appUserModelId?: string;
}

export interface WindowsShortcutUpdate {
  target: string;
  cwd: string;
  icon: string;
  iconIndex: number;
  appUserModelId: string;
}

function normalizeWinPath(p: string): string {
  return p.trim().replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase();
}

const VERSIONED_ICO_RE = /^icon-[A-Za-z0-9._-]+\.ico$/i;

/**
 * Resolves the cache-busted `.ico` inside `resourcesPath` for Windows shortcuts: prefers an existing
 * per-install `icon-*.ico` written by NSIS `customInstall`, otherwise creates `icon-<version>.ico`
 * from `resources/icon.ico` (falling back to `resources/icon.ico` if the directory is read-only).
 */
export function resolveWindowsShortcutIcon(o: {
  resourcesPath: string;
  version: string;
  readdir?: (dir: string) => string[];
  exists?: (path: string) => boolean;
  copyFile?: (src: string, dst: string) => void;
}): string | undefined {
  const exists = o.exists ?? existsSync;
  const listDir = o.readdir ?? readdirSync;
  const copyFile = o.copyFile ?? copyFileSync;
  const safeVersion =
    o.version
      .trim()
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'current';
  const versionLower = safeVersion.toLowerCase();
  const exactName = `icon-${versionLower}.ico`;
  const tickPrefix = `icon-${versionLower}-`;

  let entries: string[] = [];
  try {
    entries = listDir(o.resourcesPath);
  } catch {
    entries = [];
  }
  const byNumericName = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });
  const versioned = entries.filter((name) => VERSIONED_ICO_RE.test(name)).sort(byNumericName);
  const preferredTick = versioned.filter((name) => name.toLowerCase().startsWith(tickPrefix));
  const preferredExact = versioned.filter((name) => name.toLowerCase() === exactName);
  const picked = preferredTick.at(-1) ?? preferredExact.at(-1) ?? versioned.at(-1);
  if (picked) {
    const full = winPath.join(o.resourcesPath, picked);
    if (exists(full)) return full;
  }

  const staticIco = winPath.join(o.resourcesPath, 'icon.ico');
  const hasResourcesIco = exists(staticIco);
  if (!hasResourcesIco) return undefined;

  const versionedIco = winPath.join(o.resourcesPath, `icon-${safeVersion}.ico`);
  let versionedCopyOk = exists(versionedIco);
  if (!versionedCopyOk) {
    try {
      copyFile(staticIco, versionedIco);
      versionedCopyOk = exists(versionedIco);
    } catch {
      versionedCopyOk = false;
    }
  }
  const source = shortcutIconSource({ hasResourcesIco, versionedCopyOk });
  return source === 'versioned-ico' ? versionedIco : staticIco;
}

/**
 * Returns whether an existing Windows `.lnk` belongs to Harness Relay: either its AppUserModelID
 * matches, its target matches `expectedExe`, or Windows retargeted it into an NSIS `old-install`
 * temp directory during an upgrade (`electron-builder#10837`).
 */
export function isHarnessRelayShortcut(details: WindowsShortcutDetails, expectedExe: string, expectedAppId: string): boolean {
  const normExe = normalizeWinPath(expectedExe);
  const normTarget = normalizeWinPath(details.target ?? '');
  const normAppId = expectedAppId.trim().toLowerCase();
  const normAumi = details.appUserModelId?.trim().toLowerCase() ?? '';
  if (normAppId && normAumi === normAppId) return true;
  if (normExe && normTarget === normExe) return true;
  const exeBase = winPath.basename(normExe);
  if (exeBase && normTarget.endsWith(`\\old-install\\${exeBase}`)) return true;
  return false;
}

/**
 * Decides whether a candidate Windows shortcut should be skipped, left untouched, or updated so its
 * target, fresh `.ico` icon location (index 0), and AppUserModelID are healthy.
 */
export function planWindowsShortcutRepair(o: {
  exists: boolean;
  details?: WindowsShortcutDetails;
  expectedExe: string;
  expectedIcon: string;
  expectedAppId: string;
  iconExists?: (path: string) => boolean;
}): { action: ShortcutRepairAction; update?: WindowsShortcutUpdate } {
  const details = o.details;
  const owned = o.exists && !!details && isHarnessRelayShortcut(details, o.expectedExe, o.expectedAppId);
  const normExpectedExe = normalizeWinPath(o.expectedExe);
  const normExpectedIcon = normalizeWinPath(o.expectedIcon);
  const targetMatches = owned && normalizeWinPath(details.target ?? '') === normExpectedExe;
  const iconPath = details?.icon?.trim() ?? '';
  const iconCheck = o.iconExists ?? existsSync;
  const iconIsFreshIco =
    owned &&
    !!iconPath &&
    iconPath.toLowerCase().endsWith('.ico') &&
    normalizeWinPath(iconPath) === normExpectedIcon &&
    (details.iconIndex ?? 0) === 0 &&
    iconCheck(iconPath);
  const aumiMatches = owned && (details.appUserModelId?.trim().toLowerCase() ?? '') === o.expectedAppId.trim().toLowerCase();
  const action = shortcutRepairAction({
    exists: o.exists,
    owned,
    targetMatches,
    iconIsFreshIco,
    aumiMatches,
  });
  if (action !== 'repair') return { action };
  return {
    action,
    update: {
      target: o.expectedExe,
      cwd: winPath.dirname(o.expectedExe),
      icon: o.expectedIcon,
      iconIndex: 0,
      appUserModelId: o.expectedAppId,
    },
  };
}

/**
 * Deduplicated Windows shortcut paths managed for Harness Relay (Desktop, local-profile Desktop when
 * OneDrive redirects Desktop, Start Menu, and Taskbar pinned shortcut).
 */
export function windowsShortcutCandidates(o: {
  desktopDir?: string;
  profileDir?: string;
  appDataDir?: string;
  shortcutName?: string;
}): string[] {
  const name = `${o.shortcutName?.trim() || 'Harness Relay'}.lnk`;
  const raw: string[] = [];
  if (o.desktopDir?.trim()) raw.push(winPath.join(o.desktopDir.trim(), name));
  if (o.profileDir?.trim()) raw.push(winPath.join(o.profileDir.trim(), 'Desktop', name));
  if (o.appDataDir?.trim()) {
    raw.push(winPath.join(o.appDataDir.trim(), 'Microsoft', 'Windows', 'Start Menu', 'Programs', name));
    raw.push(winPath.join(o.appDataDir.trim(), 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar', name));
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of raw) {
    const key = normalizeWinPath(p);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}

/** Resolves Windows' built-in `ie4uinit.exe` under SystemRoot so PATH lookup cannot hijack it. */
export function ie4uinitExe(env: NodeJS.ProcessEnv = process.env): string {
  const root = env.SystemRoot?.trim() || env.SYSTEMROOT?.trim() || 'C:\\Windows';
  return winPath.join(root, 'System32', 'ie4uinit.exe');
}
