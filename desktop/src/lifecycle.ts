/**
 * The desktop app's decisions that don't need Electron, kept apart from main.ts so they can be
 * tested: what opening the app again does, when a stopped server is worth a notification, which
 * address the browser opens, and how the app is started at login.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { VoiceShortcut } from '../../src/shared/types';
import type { ServerState } from './supervisor';

/** Electron globalShortcut accelerator for the configured voice-control shortcut, or null when disabled. */
export function electronVoiceAccelerator(shortcut: VoiceShortcut | undefined): string | null {
  if (shortcut === 'off') return null;
  if (shortcut === 'Control+Space' || shortcut === 'Control+Shift+Space' || shortcut === 'Alt+Space') return shortcut;
  return 'Alt+Space';
}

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
