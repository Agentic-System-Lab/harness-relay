/**
 * The desktop app's own settings, in desktop.json in its user-data folder. Everything else (the
 * conversations, the server's settings) is the server's, in its data folder.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEFAULT_PORT } from '../../src/server/ports';
import { parseVersion } from '../../scripts/release';
import { asDesktopLang, type DesktopLang } from './i18n';

export interface DesktopPrefs {
  /** Keep the computer from going to sleep while the app runs (so the phone can reach it); on by default. */
  keepAwake: boolean;
  /** The port the server listens on (also the one shared with the tailnet). */
  port: number;
  /**
   * This computer's tailnet name, last seen: the server answers to it from the start, also when the
   * app starts at login before Tailscale has connected (the phone would get "Forbidden host").
   */
  tailnetName?: string;
  /** The size the chat's window had when it was last closed. */
  window?: { width: number; height: number };
  /**
   * The language the chat in the app's window last showed: the app's menus and dialogs follow it, also
   * at the next start, before the window opens (none until it has told the app: the system's then).
   */
  lang?: DesktopLang;
  /**
   * Windows: where the user chose to run the server, in WSL2 (desktop/src/wsl.ts) or on Windows itself;
   * none until they choose (`serverRuntime`: WSL2 for a new install).
   */
  runtime?: 'wsl' | 'native';
  /** Windows: the server has run in WSL2 here (`serverRuntime`): a start on Windows since, when WSL2 could not start once, does not move it there for good. */
  wslRan?: true;
  /**
   * Windows: how many times in a row WSL2 could not be set up for a new install trying it by itself
   * (`afterWslProblem`): tried again at the next starts until `WSL_TRIES`.
   */
  wslFailed?: number;
  /**
   * Windows: the user opted to copy their native Windows data into WSL2 on the next switch (persisted
   * across a reboot after `wsl --install --no-distribution`, cleared once copied or switched back).
   */
  wslMigratePending?: true;
  /**
   * Windows: `wsl --install --no-distribution` finished and requires restarting Windows; cleared once
   * WSL2 starts, a post-reboot attempt reports a real failure, or the user switches back to native Windows.
   */
  wslRebootPending?: true;
  /**
   * Windows: wall-clock timestamp (ms) when `wslRebootPending` was set. Compared against `systemBootAt()`
   * so failures after an actual Windows restart (e.g. firmware virtualization disabled) clear the
   * reboot prompt and surface the real error instead of looping forever.
   */
  wslRebootAt?: number;
  /**
   * Which fallback default working directory this desktop install uses when neither `RELAY_DEFAULT_CWD`
   * nor Settings' saved `default_cwd` is set: `'chats'` (`~/harnessrelay/chats`) for a fresh install,
   * or `'home'` (the user's home folder) for an existing install upgraded from an earlier version.
   */
  defaultFolder?: 'chats' | 'home';
  /**
   * Whether the desktop app has settled its one-time startup default for "Open at login"
   * (`resolveDefaultOpenAtLogin()` in `desktop/src/lifecycle.ts`). Once `true`, startup never
   * re-enables "Open at login" if the user turns it off in the tray menu or OS settings.
   */
  openAtLoginInitialized?: true;
  /**
   * The release version the user last rolled back from (`desktop/src/rollback.ts`): its automatic
   * update dialog is suppressed until a newer version comes out (Settings still shows it).
   */
  rolledBackFrom?: string;
}

export const DEFAULT_PREFS: DesktopPrefs = { keepAwake: true, port: DEFAULT_PORT };

/** Resolves the effective `keepAwake` value: honors explicit booleans and defaults to `true` otherwise. */
export function resolveKeepAwake(saved: unknown): boolean {
  return typeof saved === 'boolean' ? saved : DEFAULT_PREFS.keepAwake;
}

/** A host name: lowercase labels of letters, digits and hyphens. */
const HOST_NAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** The settings in `text`; anything missing or not valid is the default. */
export function parsePrefs(text: string | undefined): DesktopPrefs {
  let raw: Partial<Record<keyof DesktopPrefs, unknown>> = {};
  try {
    const v = text ? JSON.parse(text) : {};
    if (v && typeof v === 'object' && !Array.isArray(v)) raw = v;
  } catch {
    /* a damaged file: the defaults */
  }
  const port = raw.port;
  const name = typeof raw.tailnetName === 'string' ? raw.tailnetName.trim().toLowerCase() : '';
  const win = raw.window as { width?: unknown; height?: unknown } | undefined;
  const side = (v: unknown, min: number) => (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= 10_000 ? v : undefined);
  const width = side(win?.width, 360);
  const height = side(win?.height, 400);
  const lang = asDesktopLang(raw.lang);
  const runtime = raw.runtime === 'wsl' || raw.runtime === 'native' ? raw.runtime : undefined;
  const defaultFolder = raw.defaultFolder === 'chats' || raw.defaultFolder === 'home' ? raw.defaultFolder : undefined;
  const rolledBackFromRaw = typeof raw.rolledBackFrom === 'string' ? raw.rolledBackFrom.trim() : '';
  const rolledBackFrom = rolledBackFromRaw && parseVersion(rolledBackFromRaw).ok ? rolledBackFromRaw : undefined;
  return {
    keepAwake: resolveKeepAwake(raw.keepAwake),
    port: typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535 ? port : DEFAULT_PREFS.port,
    ...(HOST_NAME.test(name) ? { tailnetName: name } : {}),
    ...(width && height ? { window: { width, height } } : {}),
    ...(lang ? { lang } : {}),
    ...(runtime ? { runtime } : {}),
    ...(raw.wslRan === true ? { wslRan: true as const } : {}),
    ...(Number.isInteger(raw.wslFailed) && (raw.wslFailed as number) > 0 && (raw.wslFailed as number) < 100
      ? { wslFailed: raw.wslFailed as number }
      : {}),
    ...(raw.wslMigratePending === true ? { wslMigratePending: true as const } : {}),
    ...(raw.wslRebootPending === true ? { wslRebootPending: true as const } : {}),
    ...(raw.wslRebootPending === true && typeof raw.wslRebootAt === 'number' && Number.isFinite(raw.wslRebootAt) && raw.wslRebootAt > 0
      ? { wslRebootAt: Math.floor(raw.wslRebootAt) }
      : {}),
    ...(defaultFolder ? { defaultFolder } : {}),
    ...(raw.openAtLoginInitialized === true ? { openAtLoginInitialized: true as const } : {}),
    ...(rolledBackFrom ? { rolledBackFrom } : {}),
  };
}

/**
 * The settings with the language the chat in the window shows (`value`, as the server passed it on),
 * or undefined when it is no language of ours or the one kept already: nothing to save or rebuild.
 */
export function withLang(prefs: DesktopPrefs, value: unknown): DesktopPrefs | undefined {
  const lang = asDesktopLang(value);
  return lang && lang !== prefs.lang ? { ...prefs, lang } : undefined;
}

export function loadPrefs(file: string): DesktopPrefs {
  let text: string | undefined;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    /* none yet */
  }
  return parsePrefs(text);
}

/** Written to a temporary file first, so a crash never leaves half a file. */
export function savePrefs(file: string, prefs: DesktopPrefs): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(prefs, null, 2)}\n`);
  renameSync(tmp, file);
}
