import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { autostartFile, desktopEntry, execArg, execLine, isAutostartOn, setAutostart } from '../desktop/src/autostart';
import { DESKTOP_MESSAGES, appLang, asDesktopLang, pickLang } from '../desktop/src/i18n';
import type { ManualReason, UpdateFailure } from '../desktop/src/update';
import {
  buildWindowsIco,
  DESKTOP_ICONS,
  encodeIco,
  encodeIcoDib,
  encodePngRgba,
  hasValidWindowsIconSet,
  icoEncodingForSize,
  inspectIcns,
  inspectIco,
  inspectPeIcons,
  LINUX_ICON_SIZES,
  packagedIconsValid,
  pngDimensions,
  rasterizeIcon,
  REQUIRED_ICNS_TYPES,
  trayIconPath,
  WINDOWS_ICO_SIZES,
  windowIconPath,
} from '../desktop/src/icons';
import {
  buildPickerInitScript,
  CANCEL_TITLE,
  chosenWithoutPicker,
  displayStreams,
  macSystemPickerAvailable,
  macSystemPickerSource,
  PICK_TITLE_PREFIX,
  parsePickerTitle,
  pickDisplaySource,
  renderPickerHtml,
  toPickerSources,
} from '../desktop/src/displayPicker';
import {
  chatAddress,
  crashNotice,
  displayMediaDecision,
  finalizeDefaultOpenAtLogin,
  guardContents,
  HIDDEN_ARG,
  ie4uinitExe,
  isHarnessRelayShortcut,
  launchCommand,
  linkAction,
  needsRestartFor,
  permissionAllowed,
  permissionChecked,
  planWindowsShortcutRepair,
  reopenAction,
  resolveDefaultOpenAtLogin,
  resolveWindowsShortcutIcon,
  shortcutIconSource,
  shortcutRepairAction,
  startedAtLogin,
  tailnetName,
  windowsShortcutCandidates,
} from '../desktop/src/lifecycle';
import { packagedApps } from '../desktop/scripts/packaged';
import { appManifest } from '../desktop/src/manifest';
import { ServerLog } from '../desktop/src/log';
import { DEFAULT_PREFS, loadPrefs, parsePrefs, resolveKeepAwake, savePrefs, withLang } from '../desktop/src/prefs';
import { browserDir, LEGACY_SIGN_IN, prepareBrowserDir } from '../desktop/src/profile';

const dir = mkdtempSync(join(tmpdir(), 'relay-desktop-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('open at login on Linux', () => {
  it('leaves plain arguments alone and quotes the others', () => {
    expect(execArg('/opt/Harness/harness-relay')).toBe('/opt/Harness/harness-relay');
    expect(execArg('--hidden')).toBe('--hidden');
    expect(execArg('/opt/Harness Relay/harness-relay')).toBe('"/opt/Harness Relay/harness-relay"');
    expect(execArg('a"b$c`d')).toBe('"a\\"b\\$c\\`d"');
    expect(execArg('')).toBe('""');
  });

  it('doubles % (field codes) and escapes backslashes once more for the string value', () => {
    expect(execArg('100%')).toBe('100%%');
    // A literal backslash takes four in the file (Desktop Entry Specification).
    expect(execLine(['a\\b'])).toBe('"a\\\\\\\\b"');
  });

  it('writes an entry that starts the app hidden', () => {
    const entry = desktopEntry({
      name: 'Harness Relay',
      comment: 'Open\nHarness Relay',
      icon: 'harness-relay',
      exec: ['/opt/Harness Relay/harness-relay', '--hidden'],
    });
    expect(entry).toContain('[Desktop Entry]\nType=Application\nName=Harness Relay\nComment=Open Harness Relay\nIcon=harness-relay\n');
    expect(entry).toContain('Exec="/opt/Harness Relay/harness-relay" --hidden\n');
    expect(entry).toContain('X-GNOME-Autostart-enabled=true');
    // Without an icon, the Icon= line is omitted.
    expect(desktopEntry({ name: 'Harness Relay', comment: 'Open', exec: ['/opt/harness-relay'] })).not.toContain('Icon=');
  });

  it('puts it in $XDG_CONFIG_HOME/autostart, or ~/.config/autostart', () => {
    expect(autostartFile({}, '/home/me')).toBe(join('/home/me', '.config', 'autostart', 'harness-relay.desktop'));
    expect(autostartFile({ XDG_CONFIG_HOME: '/cfg' }, '/home/me')).toBe(join('/cfg', 'autostart', 'harness-relay.desktop'));
  });

  it('turns on by writing the entry and off by removing it', () => {
    const file = autostartFile({ XDG_CONFIG_HOME: dir }, '/unused');
    expect(isAutostartOn(file)).toBe(false);
    setAutostart(file, true, 'entry');
    expect(readFileSync(file, 'utf8')).toBe('entry');
    expect(isAutostartOn(file)).toBe(true);
    setAutostart(file, false, 'entry');
    expect(existsSync(file)).toBe(false);
    setAutostart(file, false, 'entry'); // already off
  });

  it('enables Open at login once by default for fresh installs without overriding existing installs or later opt-outs', () => {
    // Fresh install: enables in OS and persists initialized marker.
    const fresh = resolveDefaultOpenAtLogin({ initialized: false, currentlyOn: false, hasExistingInstall: false });
    expect(fresh).toEqual({ enableInOs: true, persistInitialized: true });
    expect(finalizeDefaultOpenAtLogin(fresh, true)).toEqual({ enableInOs: true, persistInitialized: true });
    // If OS registration throws, do not persist initialized so a later start can retry.
    expect(finalizeDefaultOpenAtLogin(fresh, false)).toEqual({ enableInOs: false, persistInitialized: false });

    // Once initialized, never re-enables even if the user later turns Open at login off (in tray or OS settings).
    for (const currentlyOn of [false, true]) {
      for (const hasExistingInstall of [false, true]) {
        const dec = resolveDefaultOpenAtLogin({ initialized: true, currentlyOn, hasExistingInstall });
        expect(dec).toEqual({ enableInOs: false, persistInitialized: false });
        expect(finalizeDefaultOpenAtLogin(dec, false)).toEqual(dec);
        expect(finalizeDefaultOpenAtLogin(dec, true)).toEqual(dec);
      }
    }

    // Already enabled in OS before initialization: do not rewrite OS entry, just persist initialized.
    for (const hasExistingInstall of [false, true]) {
      const dec = resolveDefaultOpenAtLogin({ initialized: false, currentlyOn: true, hasExistingInstall });
      expect(dec).toEqual({ enableInOs: false, persistInitialized: true });
      expect(finalizeDefaultOpenAtLogin(dec, false)).toEqual(dec);
    }

    // Upgraded existing install with Open at login off: keep off, persist initialized so future runs stay settled.
    const existing = resolveDefaultOpenAtLogin({ initialized: false, currentlyOn: false, hasExistingInstall: true });
    expect(existing).toEqual({ enableInOs: false, persistInitialized: true });
    expect(finalizeDefaultOpenAtLogin(existing, false)).toEqual(existing);
  });
});

describe("the desktop app's settings", () => {
  it('fills in defaults for what is missing or not valid, with keepAwake on by default', () => {
    expect(DEFAULT_PREFS.keepAwake).toBe(true);
    expect(resolveKeepAwake(undefined)).toBe(true);
    expect(resolveKeepAwake('no')).toBe(true);
    expect(resolveKeepAwake(true)).toBe(true);
    expect(resolveKeepAwake(false)).toBe(false);
    expect(parsePrefs(undefined)).toEqual(DEFAULT_PREFS);
    expect(parsePrefs('{ broken')).toEqual(DEFAULT_PREFS);
    expect(parsePrefs('[1]')).toEqual(DEFAULT_PREFS);
    expect(parsePrefs('{"keepAwake": false, "port": 9000}')).toEqual({ keepAwake: false, port: 9000 });
    expect(parsePrefs('{"keepAwake": true, "port": 9000}')).toEqual({ keepAwake: true, port: 9000 });
    expect(parsePrefs('{"keepAwake": "yes", "port": 70000}')).toEqual(DEFAULT_PREFS);
    expect(parsePrefs('{"port": 80.5}').port).toBe(DEFAULT_PREFS.port);
  });

  it("keeps the chat window's size, when it is a plausible one", () => {
    expect(parsePrefs('{"window": {"width": 1100, "height": 760}}').window).toEqual({ width: 1100, height: 760 });
    for (const bad of ['{"width": 10, "height": 760}', '{"width": 1100}', '{"width": "1100", "height": 760}', '[1100, 760]']) {
      expect(parsePrefs(`{"window": ${bad}}`).window, bad).toBeUndefined();
    }
  });

  it('keeps where the user chose to run the server on Windows, and nothing else there', () => {
    expect(parsePrefs('{"runtime": "wsl"}').runtime).toBe('wsl');
    expect(parsePrefs('{"runtime": "native"}').runtime).toBe('native');
    for (const bad of ['"WSL"', '"docker"', 'true', '1']) expect(parsePrefs(`{"runtime": ${bad}}`).runtime, bad).toBeUndefined();
    expect('runtime' in parsePrefs('{}')).toBe(false);
    // That the server ran in WSL2 here, and nothing but true.
    expect(parsePrefs('{"wslRan": true}').wslRan).toBe(true);
    expect('wslRan' in parsePrefs('{"wslRan": "yes"}')).toBe(false);
    // How many times WSL2 could not be set up in a row: a count, nothing else.
    expect(parsePrefs('{"wslFailed": 2}').wslFailed).toBe(2);
    for (const bad of ['0', '-1', '1.5', '"2"', '1000']) expect('wslFailed' in parsePrefs(`{"wslFailed": ${bad}}`), bad).toBe(false);
  });

  it('keeps the fallback defaultFolder choice (chats or home), and ignores invalid values', () => {
    expect(parsePrefs('{"defaultFolder": "chats"}').defaultFolder).toBe('chats');
    expect(parsePrefs('{"defaultFolder": "home"}').defaultFolder).toBe('home');
    expect('defaultFolder' in parsePrefs('{}')).toBe(false);
    for (const bad of ['"CHATS"', '"desktop"', 'true', '1', 'null']) {
      expect('defaultFolder' in parsePrefs(`{"defaultFolder": ${bad}}`), bad).toBe(false);
    }
  });

  it('keeps openAtLoginInitialized only when explicitly true', () => {
    expect(parsePrefs('{"openAtLoginInitialized": true}').openAtLoginInitialized).toBe(true);
    expect('openAtLoginInitialized' in parsePrefs('{}')).toBe(false);
    for (const bad of ['false', '"true"', '1', 'null']) {
      expect('openAtLoginInitialized' in parsePrefs(`{"openAtLoginInitialized": ${bad}}`), bad).toBe(false);
    }
  });

  it("keeps this computer's tailnet name, when it is a host name", () => {
    expect(parsePrefs('{"tailnetName": "My-Mac.tail1234.ts.net"}').tailnetName).toBe('my-mac.tail1234.ts.net');
    for (const bad of ['"evil.example/path"', '"localhost"', '"a b.ts.net"', '42', '""']) {
      expect(parsePrefs(`{"tailnetName": ${bad}}`).tailnetName, bad).toBeUndefined();
    }
  });

  it('keeps the language the chat in the window last showed, when it is one of ours', () => {
    expect(parsePrefs('{"lang": "zh-TW"}').lang).toBe('zh-TW');
    expect(parsePrefs('{"lang": "en"}').lang).toBe('en');
    for (const bad of ['"fr"', '"zh-tw"', '"EN"', '1', 'null', '["en"]']) {
      expect(parsePrefs(`{"lang": ${bad}}`).lang, bad).toBeUndefined();
    }
    expect(parsePrefs('{"lang": "fr"}')).toEqual(DEFAULT_PREFS);
  });

  it('takes the language the chat in the window shows only when it is one of ours and a new one', () => {
    const prefs = { ...DEFAULT_PREFS, tailnetName: 'my-mac.tail1234.ts.net' };
    expect(withLang(prefs, 'zh-TW')).toEqual({ ...prefs, lang: 'zh-TW' });
    expect(withLang({ ...prefs, lang: 'zh-TW' }, 'en')).toEqual({ ...prefs, lang: 'en' });
    // The one kept already: nothing to save or rebuild.
    expect(withLang({ ...prefs, lang: 'en' }, 'en')).toBeUndefined();
    for (const bad of ['fr', 'zh-tw', '', undefined, null, 1, { lang: 'en' }]) expect(withLang(prefs, bad), String(bad)).toBeUndefined();
    // The settings it was given stay as they were.
    expect(prefs).toEqual({ ...DEFAULT_PREFS, tailnetName: 'my-mac.tail1234.ts.net' });
  });

  it('saves and loads them', () => {
    const file = join(dir, 'prefs', 'desktop.json');
    expect(loadPrefs(file)).toEqual(DEFAULT_PREFS);
    savePrefs(file, { keepAwake: false, port: 8799 });
    expect(loadPrefs(file)).toEqual({ keepAwake: false, port: 8799 });
    savePrefs(file, { keepAwake: true, port: 8799, lang: 'zh-TW', openAtLoginInitialized: true });
    expect(loadPrefs(file)).toEqual({ keepAwake: true, port: 8799, lang: 'zh-TW', openAtLoginInitialized: true });
    expect(existsSync(`${file}.tmp`)).toBe(false);
    writeFileSync(file, 'garbage');
    expect(loadPrefs(file)).toEqual(DEFAULT_PREFS);
  });
});

describe("the desktop app's language", () => {
  it('follows the system: any Chinese → 繁體中文, otherwise English', () => {
    expect(pickLang(['zh-Hant-TW'])).toBe('zh-TW');
    expect(pickLang(['zh-CN', 'en-US'])).toBe('zh-TW');
    expect(pickLang(['en-GB', 'zh-TW'])).toBe('en');
    expect(pickLang(['fr-FR', 'zh-TW'])).toBe('zh-TW');
    expect(pickLang(['fr-FR'])).toBe('en');
    expect(pickLang([])).toBe('en');
  });

  it("follows the chat in the app's window once it has told the app, whatever the system's", () => {
    expect(appLang(undefined, ['zh-Hant-TW'])).toBe('zh-TW');
    expect(appLang(undefined, ['en-US'])).toBe('en');
    expect(appLang('en', ['zh-Hant-TW'])).toBe('en');
    expect(appLang('zh-TW', ['en-US'])).toBe('zh-TW');
    // Named as the chat names them: anything else is no language of ours.
    expect(asDesktopLang('zh-TW')).toBe('zh-TW');
    expect(asDesktopLang('en')).toBe('en');
    for (const bad of ['zh', 'zh-tw', 'en-US', '', undefined, null, 1, {}]) expect(asDesktopLang(bad), String(bad)).toBeUndefined();
  });

  it('has the same messages in both languages', () => {
    const shape = (m: object) =>
      Object.entries(m)
        .map(([k, v]) => `${k}:${typeof v}:${typeof v === 'function' ? v.length : ''}`)
        .sort();
    expect(shape(DESKTOP_MESSAGES.en)).toEqual(shape(DESKTOP_MESSAGES['zh-TW']));
    // Messages that take one of a few reasons say each of them.
    const reasons: Record<string, readonly string[]> = {
      updateManualDetail: ['not-packaged', 'no-installer', 'no-checksum', 'read-only', 'not-appimage'] satisfies ManualReason[],
      updateFailedDetail: ['download', 'checksum', 'unpack', 'verify', 'replace', 'start'] satisfies UpdateFailure[],
      rollbackFailedDetail: ['download', 'checksum', 'unpack', 'verify', 'replace', 'start'] satisfies UpdateFailure[],
    };
    for (const m of Object.values(DESKTOP_MESSAGES)) {
      for (const [k, v] of Object.entries(m)) {
        const call = v as (...a: unknown[]) => string;
        const texts = typeof v !== 'function' ? [v] : reasons[k] ? reasons[k].map((r) => call(r)) : [call('x', 'y')];
        for (const text of texts) expect(text, k).toBeTruthy();
      }
    }
  });
});

/** Decodes an 8-bit RGBA PNG written by encodePngRgba. */
function decode(png: Buffer): { size: number; rgba: Buffer } {
  expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
  const size = png.readUInt32BE(16);
  expect(png[25]).toBe(6); // RGBA
  let at = 8;
  const idat: Buffer[] = [];
  while (at < png.length) {
    const len = png.readUInt32BE(at);
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT') idat.push(png.subarray(at + 8, at + 8 + len));
    at += 12 + len;
  }
  const rows = inflateSync(Buffer.concat(idat));
  const rgba = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) rows.copy(rgba, y * size * 4, y * (size * 4 + 1) + 1, (y + 1) * (size * 4 + 1));
  return { size, rgba };
}

describe("the desktop app's icons", () => {
  const pixel = (rgba: Buffer, size: number, x: number, y: number) => [...rgba.subarray((y * size + x) * 4, (y * size + x) * 4 + 4)];

  it('draws the app icon as a white rounded square with the mark, transparent around it', () => {
    const icon = DESKTOP_ICONS.find((i) => i.style === 'app')!;
    expect(icon.size).toBeGreaterThanOrEqual(512); // electron-builder's minimum for macOS
    const { size, rgba } = decode(encodePngRgba(icon.size, rasterizeIcon(icon)));
    expect(size).toBe(1024);
    expect(pixel(rgba, size, 0, 0)[3]).toBe(0); // corner
    expect(pixel(rgba, size, 110, 110)[3]).toBe(0); // cut off by the rounded corner
    expect(pixel(rgba, size, 200, 200)).toEqual([255, 255, 255, 255]); // inside it
    expect(pixel(rgba, size, 512, 140)).toEqual([255, 255, 255, 255]); // top edge of the square
    // The Claude Code circle, left of the middle, in its colour.
    expect(pixel(rgba, size, 380, 500)).toEqual([0xd9, 0x77, 0x57, 255]);
  });

  it('draws the menu-bar icon black on transparent, for macOS to tint', () => {
    for (const icon of DESKTOP_ICONS.filter((i) => i.style === 'template')) {
      const { size, rgba } = decode(encodePngRgba(icon.size, rasterizeIcon(icon)));
      expect(size).toBe(icon.size);
      for (let i = 0; i < rgba.length; i += 4) expect([rgba[i], rgba[i + 1], rgba[i + 2]]).toEqual([0, 0, 0]);
      const opaque = [...Array(size * size).keys()].filter((p) => rgba[p * 4 + 3] === 255).length;
      expect(opaque).toBeGreaterThan(size * size * 0.2);
      expect(pixel(rgba, size, 0, 0)[3]).toBe(0);
    }
  });

  it('names the high-density tray icons @2x, at twice the size', () => {
    for (const icon of DESKTOP_ICONS.filter((i) => i.file.includes('@2x'))) {
      const base = DESKTOP_ICONS.find((i) => i.file === icon.file.replace('@2x', ''))!;
      expect(icon.size).toBe(base.size * 2);
    }
  });

  it('encodes Windows ICO with 32-bit BGRA DIB frames for sizes < 256 and PNG for 256', () => {
    const ico = buildWindowsIco();
    const parsed = inspectIco(ico);
    expect(parsed.ok, parsed.error).toBe(true);
    expect(parsed.entries.map((e) => e.size)).toEqual([...WINDOWS_ICO_SIZES]);
    expect(hasValidWindowsIconSet(parsed.entries)).toBe(true);
    for (const entry of parsed.entries) {
      expect(entry.bitCount).toBe(32);
      expect(entry.encoding).toBe(icoEncodingForSize(entry.size));
    }
    // Verify DIB pixel order (bottom-up BGRA) and 1-bit AND transparency mask on a 2x2 synthetic frame.
    const rgba = Buffer.from([
      0,
      0,
      0,
      0, // (0,0) top-left: transparent
      0xd9,
      0x77,
      0x57,
      255, // (1,0) top-right: Claude orange
      0x10,
      0xa3,
      0x7f,
      255, // (0,1) bottom-left: Codex green
      0x7c,
      0x5c,
      0xff,
      255, // (1,1) bottom-right: Grok purple
    ]);
    const dib = encodeIcoDib(2, rgba);
    expect(dib.readUInt32LE(0)).toBe(40); // BITMAPINFOHEADER
    expect(dib.readInt32LE(4)).toBe(2); // width
    expect(dib.readInt32LE(8)).toBe(4); // height * 2 (XOR + AND)
    expect(dib.readUInt16LE(14)).toBe(32); // 32-bit BGRA
    // First row in DIB is bottom row (y = 1): Codex green then Grok purple in BGRA order.
    expect([...dib.subarray(40, 44)]).toEqual([0x7f, 0xa3, 0x10, 255]);
    expect([...dib.subarray(44, 48)]).toEqual([0xff, 0x5c, 0x7c, 255]);
    // Second row in DIB is top row (y = 0): transparent then Claude orange.
    expect([...dib.subarray(48, 52)]).toEqual([0, 0, 0, 0]);
    expect([...dib.subarray(52, 56)]).toEqual([0x57, 0x77, 0xd9, 255]);
    // AND mask starts at 40 + 16 = 56 (4 bytes per row): bottom row all opaque (0x00), top row bit 7 = 1 (0x80).
    expect(dib[56]).toBe(0x00);
    expect(dib[60]).toBe(0x80);

    // Rejects all-PNG ICO where small frames lack DIB encoding.
    const allPngEntries = WINDOWS_ICO_SIZES.map((s) => ({
      size: s,
      width: s,
      height: s,
      bitCount: 32,
      dataSize: 100,
      encoding: 'png' as const,
    }));
    expect(hasValidWindowsIconSet(allPngEntries)).toBe(false);
    // Rejects truncated or invalid ICO buffers and mismatched PNG input buffers.
    expect(inspectIco(Buffer.alloc(4)).ok).toBe(false);
    expect(inspectIco(Buffer.from([0, 0, 2, 0, 1, 0])).ok).toBe(false);
    expect(() => encodeIco([])).toThrow();
    expect(() => encodePngRgba(16, Buffer.alloc(10))).toThrow(RangeError);
    // Rejects a header-only 40-byte DIB payload inside an ICO.
    const truncDib = Buffer.alloc(40);
    truncDib.writeUInt32LE(40, 0);
    truncDib.writeInt32LE(16, 4);
    truncDib.writeInt32LE(32, 8);
    truncDib.writeUInt16LE(1, 12);
    truncDib.writeUInt16LE(32, 14);
    const fakeIco = Buffer.alloc(6 + 16 + 40);
    fakeIco.writeUInt16LE(1, 2);
    fakeIco.writeUInt16LE(1, 4);
    fakeIco[6] = 16;
    fakeIco[7] = 16;
    fakeIco.writeUInt16LE(1, 10);
    fakeIco.writeUInt16LE(32, 12);
    fakeIco.writeUInt32LE(40, 14);
    fakeIco.writeUInt32LE(22, 18);
    truncDib.copy(fakeIco, 22);
    expect(inspectIco(fakeIco).ok).toBe(false);
  });

  it('resolves runtime window and tray icon paths cleanly on macOS, Windows, and Linux', () => {
    expect(windowIconPath({ platform: 'darwin', packaged: true, appPath: '/app.asar', resourcesPath: '/res' })).toBeUndefined();
    expect(
      windowIconPath({
        platform: 'win32',
        packaged: true,
        appPath: 'C:\\App\\resources\\app.asar',
        resourcesPath: 'C:\\App\\resources',
        exists: (p) => p === join('C:\\App\\resources', 'icon.ico'),
      }),
    ).toBe(join('C:\\App\\resources', 'icon.ico'));
    expect(
      windowIconPath({
        platform: 'win32',
        packaged: false,
        appPath: 'C:\\repo\\desktop\\build\\app',
        resourcesPath: 'C:\\electron\\resources',
        exists: (p) => p === join('C:\\repo\\desktop\\build\\app', '..', 'resources', 'icon.ico'),
      }),
    ).toBe(join('C:\\repo\\desktop\\build\\app', '..', 'resources', 'icon.ico'));
    // Falls back to app.png when icon.ico is missing on disk.
    expect(
      windowIconPath({
        platform: 'win32',
        packaged: true,
        appPath: 'C:\\App\\resources\\app.asar',
        resourcesPath: 'C:\\App\\resources',
        exists: () => false,
      }),
    ).toBe(join('C:\\App\\resources\\app.asar', 'icons', 'app.png'));
    expect(windowIconPath({ platform: 'linux', packaged: true, appPath: '/opt/app.asar', resourcesPath: '/opt' })).toBe(
      join('/opt/app.asar', 'icons', 'app.png'),
    );
    expect(trayIconPath({ platform: 'darwin', appPath: '/app' })).toEqual({
      path: join('/app', 'icons', 'trayTemplate.png'),
      template: true,
    });
    expect(trayIconPath({ platform: 'win32', appPath: '/app' })).toEqual({ path: join('/app', 'icons', 'tray.png'), template: false });
    expect(trayIconPath({ platform: 'linux', appPath: '/app' })).toEqual({ path: join('/app', 'icons', 'tray.png'), template: false });
  });

  it('inspects PNG dimensions, macOS ICNS chunks, and Win32 PE RT_GROUP_ICON / RT_ICON resources', () => {
    const png16 = encodePngRgba(16, rasterizeIcon({ size: 16, style: 'app' }));
    expect(pngDimensions(png16)).toEqual({ width: 16, height: 16 });
    expect(pngDimensions(Buffer.from('not-a-png'))).toBeUndefined();

    // Minimal valid ICNS with all required chunk types.
    const icnsBody = Buffer.concat(
      REQUIRED_ICNS_TYPES.map((t) => {
        const hdr = Buffer.alloc(8);
        hdr.write(t, 0, 'ascii');
        hdr.writeUInt32BE(12, 4);
        return Buffer.concat([hdr, Buffer.alloc(4)]);
      }),
    );
    const icnsHdr = Buffer.alloc(8);
    icnsHdr.write('icns', 0, 'ascii');
    icnsHdr.writeUInt32BE(8 + icnsBody.length, 4);
    const icns = inspectIcns(Buffer.concat([icnsHdr, icnsBody]));
    expect(icns).toEqual({ ok: true, types: [...REQUIRED_ICNS_TYPES] });
    expect(inspectIcns(Buffer.from('bad!')).ok).toBe(false);

    // Minimal valid PE32+ executable with a .rsrc section embedding buildWindowsIco() frames.
    const ico = buildWindowsIco();
    const icoInfo = inspectIco(ico);
    expect(icoInfo.ok).toBe(true);
    const payloads: { size: number; data: Buffer }[] = [];
    for (let i = 0; i < icoInfo.entries.length; i++) {
      const off = 6 + i * 16;
      const dataSize = ico.readUInt32LE(off + 8);
      const dataOffset = ico.readUInt32LE(off + 12);
      payloads.push({ size: icoInfo.entries[i]!.size, data: ico.subarray(dataOffset, dataOffset + dataSize) });
    }
    const grpBuf = Buffer.alloc(6 + payloads.length * 14);
    grpBuf.writeUInt16LE(1, 2);
    grpBuf.writeUInt16LE(payloads.length, 4);
    payloads.forEach((p, idx) => {
      const o = 6 + idx * 14;
      const dim = p.size === 256 ? 0 : p.size;
      grpBuf[o] = dim;
      grpBuf[o + 1] = dim;
      grpBuf.writeUInt16LE(1, o + 4);
      grpBuf.writeUInt16LE(32, o + 6);
      grpBuf.writeUInt32LE(p.data.length, o + 8);
      grpBuf.writeUInt16LE(idx + 1, o + 12);
    });

    // Lay out a minimal 3-level .rsrc section at VA 0x1000, file offset 0x200.
    const rsrcVa = 0x1000;
    const rsrcRawPtr = 0x200;
    const chunks: Buffer[] = [];
    let cursor = 0;
    const reserve = (n: number) => {
      const at = cursor;
      cursor += n;
      chunks.push(Buffer.alloc(n));
      return at;
    };
    const writeDir = (at: number, entries: { id: number; isDir: boolean; target: number }[]) => {
      const b = Buffer.alloc(16 + entries.length * 8);
      b.writeUInt16LE(entries.length, 14);
      entries.forEach((e, i) => {
        b.writeUInt32LE(e.id, 16 + i * 8);
        b.writeUInt32LE(((e.isDir ? 0x80000000 : 0) | e.target) >>> 0, 16 + i * 8 + 4);
      });
      b.copy(rsrcOut, at);
    };
    const writeLeaf = (at: number, dataRva: number, dataSize: number) => {
      rsrcOut.writeUInt32LE(dataRva, at);
      rsrcOut.writeUInt32LE(dataSize, at + 4);
    };
    const rootOff = reserve(16 + 2 * 8);
    const rtIconIdDirOff = reserve(16 + payloads.length * 8);
    const rtIconLangDirOffs = payloads.map(() => reserve(16 + 8));
    const rtIconLeafOffs = payloads.map(() => reserve(16));
    const rtGroupIdDirOff = reserve(16 + 8);
    const rtGroupLangDirOff = reserve(16 + 8);
    const rtGroupLeafOff = reserve(16);
    const rtIconDataOffs = payloads.map((p) => reserve(p.data.length));
    const rtGroupDataOff = reserve(grpBuf.length);
    const rsrcOut = Buffer.alloc(cursor);
    writeDir(rootOff, [
      { id: 3, isDir: true, target: rtIconIdDirOff },
      { id: 14, isDir: true, target: rtGroupIdDirOff },
    ]);
    writeDir(
      rtIconIdDirOff,
      payloads.map((_, i) => ({ id: i + 1, isDir: true, target: rtIconLangDirOffs[i]! })),
    );
    payloads.forEach((p, i) => {
      writeDir(rtIconLangDirOffs[i]!, [{ id: 1033, isDir: false, target: rtIconLeafOffs[i]! }]);
      writeLeaf(rtIconLeafOffs[i]!, rsrcVa + rtIconDataOffs[i]!, p.data.length);
      p.data.copy(rsrcOut, rtIconDataOffs[i]!);
    });
    writeDir(rtGroupIdDirOff, [{ id: 1, isDir: true, target: rtGroupLangDirOff }]);
    writeDir(rtGroupLangDirOff, [{ id: 1033, isDir: false, target: rtGroupLeafOff }]);
    writeLeaf(rtGroupLeafOff, rsrcVa + rtGroupDataOff, grpBuf.length);
    grpBuf.copy(rsrcOut, rtGroupDataOff);

    const pe = Buffer.alloc(rsrcRawPtr + rsrcOut.length);
    pe.write('MZ', 0, 'latin1');
    pe.writeUInt32LE(0x80, 0x3c); // e_lfanew
    pe.write('PE\0\0', 0x80, 'latin1');
    pe.writeUInt16LE(1, 0x80 + 6); // NumberOfSections
    pe.writeUInt16LE(240, 0x80 + 20); // SizeOfOptionalHeader (PE32+)
    const opt = 0x80 + 24;
    pe.writeUInt16LE(0x20b, opt); // PE32+
    pe.writeUInt32LE(16, opt + 108); // NumberOfRvaAndSizes
    pe.writeUInt32LE(rsrcVa, opt + 112 + 16); // Resource directory RVA
    pe.writeUInt32LE(rsrcOut.length, opt + 112 + 20); // Resource directory size
    const sec = opt + 240;
    pe.write('.rsrc', sec, 'latin1');
    pe.writeUInt32LE(rsrcOut.length, sec + 8);
    pe.writeUInt32LE(rsrcVa, sec + 12);
    pe.writeUInt32LE(rsrcOut.length, sec + 16);
    pe.writeUInt32LE(rsrcRawPtr, sec + 20);
    rsrcOut.copy(pe, rsrcRawPtr);

    const inspected = inspectPeIcons(pe);
    expect(inspected.ok, inspected.error).toBe(true);
    expect(inspected.groups).toHaveLength(1);
    expect(inspected.groups[0]!.id).toBe(1);
    expect(hasValidWindowsIconSet(inspected.groups[0]!.entries)).toBe(true);

    // PE32 (0x10b) with language-fallback lookup (group lang 1033 referencing RT_ICON lang 0).
    const pe32 = Buffer.alloc(rsrcRawPtr + rsrcOut.length);
    pe32.write('MZ', 0, 'latin1');
    pe32.writeUInt32LE(0x80, 0x3c);
    pe32.write('PE\0\0', 0x80, 'latin1');
    pe32.writeUInt16LE(1, 0x80 + 6);
    pe32.writeUInt16LE(224, 0x80 + 20); // SizeOfOptionalHeader (PE32)
    pe32.writeUInt16LE(0x10b, opt);
    pe32.writeUInt32LE(16, opt + 92);
    pe32.writeUInt32LE(rsrcVa, opt + 96 + 16);
    pe32.writeUInt32LE(rsrcOut.length, opt + 96 + 20);
    const sec32 = opt + 224;
    pe32.write('.rsrc', sec32, 'latin1');
    pe32.writeUInt32LE(rsrcOut.length, sec32 + 8);
    pe32.writeUInt32LE(rsrcVa, sec32 + 12);
    pe32.writeUInt32LE(rsrcOut.length, sec32 + 16);
    pe32.writeUInt32LE(rsrcRawPtr, sec32 + 20);
    // Patch RT_ICON lang IDs in rsrc copy from 1033 to 0 to exercise fallback lookup.
    const rsrcLang0 = Buffer.from(rsrcOut);
    for (const langDirOff of rtIconLangDirOffs) rsrcLang0.writeUInt32LE(0, langDirOff + 16);
    rsrcLang0.copy(pe32, rsrcRawPtr);
    const inspected32 = inspectPeIcons(pe32);
    expect(inspected32.ok, inspected32.error).toBe(true);
    expect(hasValidWindowsIconSet(inspected32.groups[0]!.entries)).toBe(true);

    // Malformed / edge-case PE inputs must return { ok: false } without throwing.
    expect(inspectPeIcons(Buffer.from('not-a-pe')).ok).toBe(false);
    // optSize === 0 at EOF must not throw RangeError.
    const zeroOpt = Buffer.alloc(0x80 + 24);
    zeroOpt.write('MZ', 0, 'latin1');
    zeroOpt.writeUInt32LE(0x80, 0x3c);
    zeroOpt.write('PE\0\0', 0x80, 'latin1');
    expect(inspectPeIcons(zeroOpt).ok).toBe(false);
    // Section with rawSize === 0 and VirtualSize > 0 must not map into raw file offset 0.
    const bssPe = Buffer.from(pe);
    bssPe.writeUInt32LE(0, sec + 16); // rawSize = 0
    bssPe.writeUInt32LE(0, sec + 20); // rawPtr = 0
    expect(inspectPeIcons(bssPe).ok).toBe(false);
    // Truncated RT_ICON DIB payload (40-byte header only) must fail validation.
    const badDibPe = Buffer.from(pe);
    badDibPe.writeUInt32LE(40, rsrcRawPtr + rtIconLeafOffs[0]! + 4);
    expect(inspectPeIcons(badDibPe).ok).toBe(false);
  });

  it('keeps packaging icon config wired for macOS, Windows (ICO + NSIS refresh), and Linux (hicolor + desktopName)', () => {
    const builderCfg = readFileSync(join(process.cwd(), 'desktop', 'electron-builder.yml'), 'utf8');
    expect(builderCfg).toContain('icon: icon.png');
    expect(builderCfg).toContain('icon: icon.ico');
    expect(builderCfg).toContain('to: icon.ico');
    expect(builderCfg).toContain('include: nsis/installer.nsh');
    expect(builderCfg).toContain('installerIcon: icon.ico');
    expect(builderCfg).toContain('uninstallerIcon: icon.ico');
    expect(builderCfg).toContain('installerHeaderIcon: icon.ico');
    expect(builderCfg).toContain('icon: icons');
    expect(builderCfg).toContain('syncDesktopName: true');
    const nsh = readFileSync(join(process.cwd(), 'desktop', 'nsis', 'installer.nsh'), 'utf8');
    expect(nsh).toContain('!macro customInstall');
    expect(nsh).toContain('GetTickCount');
    expect(nsh).toContain('CopyFileW');
    expect(nsh).toContain('icon-${VERSION}-$R9.ico');
    expect(nsh).toContain('!insertmacro _relayWriteShortcut "$newStartMenuLink" "$R8" "true"');
    expect(nsh).toContain('!insertmacro _relayWriteShortcut "$newDesktopLink" "$R8" "true"');
    expect(nsh).toContain('$PROFILE\\Desktop\\${SHORTCUT_NAME}.lnk');
    expect(nsh).toContain('User Pinned\\TaskBar\\${SHORTCUT_NAME}.lnk');
    expect(nsh).toContain('WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" "DisplayIcon" "$R8"');
    expect(nsh).toContain('SHChangeNotify(i 0x00002000, i 0x1005');
    expect(nsh).toContain('SHChangeNotify(i 0x08000000, i 0x1000, p 0, p 0)');
    expect(nsh).toContain('ie4uinit.exe" -show');
    // Must refresh existing shortcuts on both fresh installs and updates (not gated on $keepShortcuts == "true").
    expect(nsh).not.toContain('$keepShortcuts == "true"');
    const releaseYml = readFileSync(join(process.cwd(), '.github', 'workflows', 'release.yml'), 'utf8');
    expect(releaseYml).toContain('cp desktop/build/resources/icon.png desktop/build/resources/icon.ico "$stage/meta/resources/"');
    expect(releaseYml).toContain('cp signed-x64/meta/resources/icon.png signed-x64/meta/resources/icon.ico desktop/build/resources/');
    expect(releaseYml).toContain('cp signed-arm64/meta/resources/icon.png signed-arm64/meta/resources/icon.ico desktop/build/resources/');
    expect(LINUX_ICON_SIZES).toEqual([16, 24, 32, 48, 64, 128, 256, 512]);
    expect(packagedIconsValid({ platform: 'win32', hasRuntimePngs: true, hasPlatformIcon: true, hasDesktopName: false })).toBe(true);
    expect(packagedIconsValid({ platform: 'linux', hasRuntimePngs: true, hasPlatformIcon: true, hasDesktopName: false })).toBe(false);
    expect(packagedIconsValid({ platform: 'linux', hasRuntimePngs: true, hasPlatformIcon: true, hasDesktopName: true })).toBe(true);
  });

  it('cache-busts and self-heals Windows shortcut icons without touching deleted or unrelated shortcuts', () => {
    const resDir = 'C:\\Users\\Alice\\AppData\\Local\\Programs\\harness-relay\\resources';
    const exe = 'C:\\Users\\Alice\\AppData\\Local\\Programs\\harness-relay\\Harness Relay.exe';
    const appId = 'io.github.agentic-system-lab.harness-relay';

    // Pure source selection.
    expect(shortcutIconSource({ hasResourcesIco: true, versionedCopyOk: true })).toBe('versioned-ico');
    expect(shortcutIconSource({ hasResourcesIco: true, versionedCopyOk: false })).toBe('static-ico');
    expect(shortcutIconSource({ hasResourcesIco: false, versionedCopyOk: true })).toBe('app-exe');
    expect(shortcutIconSource({ hasResourcesIco: false, versionedCopyOk: false })).toBe('app-exe');

    // Prefers an existing per-install versioned icon written by NSIS customInstall (semver matching app.getVersion()),
    // preferring tick-busted NSIS copies over static version copies, using numeric tick ordering, and enforcing version boundaries.
    expect(
      resolveWindowsShortcutIcon({
        resourcesPath: resDir,
        version: '2026.1226.3',
        readdir: () => ['app.asar', 'icon.ico', 'icon-2026.1226.3.ico', 'icon-2026.1226.3-90000.ico', 'icon-2026.1226.3-100000.ico'],
        exists: () => true,
        copyFile: () => {
          throw new Error('should not copy when NSIS versioned icon already exists');
        },
      }),
    ).toBe(`${resDir}\\icon-2026.1226.3-100000.ico`);

    // Version prefix boundary: 2026.1226.1 must not confuse 2026.1226.10-999.ico with its own version.
    expect(
      resolveWindowsShortcutIcon({
        resourcesPath: resDir,
        version: '2026.1226.1',
        readdir: () => ['icon.ico', 'icon-2026.1226.1-50.ico', 'icon-2026.1226.10-999.ico'],
        exists: () => true,
      }),
    ).toBe(`${resDir}\\icon-2026.1226.1-50.ico`);

    // Dev versions with spaces/parentheses sanitize cleanly without trailing hyphens.
    const devCopied: string[] = [];
    expect(
      resolveWindowsShortcutIcon({
        resourcesPath: resDir,
        version: '2026-12-26-dev (a9c718be)',
        readdir: () => ['icon.ico'],
        exists: (p) => p === `${resDir}\\icon.ico` || devCopied.includes(p),
        copyFile: (_src, dst) => devCopied.push(dst),
      }),
    ).toBe(`${resDir}\\icon-2026-12-26-dev-a9c718be.ico`);

    // Creates a versioned icon from icon.ico when none exists yet; falls back to static icon.ico on EACCES.
    const copied: string[] = [];
    expect(
      resolveWindowsShortcutIcon({
        resourcesPath: resDir,
        version: '2026.1226.3',
        readdir: () => ['icon.ico'],
        exists: (p) => p === `${resDir}\\icon.ico` || copied.includes(p),
        copyFile: (_src, dst) => copied.push(dst),
      }),
    ).toBe(`${resDir}\\icon-2026.1226.3.ico`);
    expect(
      resolveWindowsShortcutIcon({
        resourcesPath: resDir,
        version: '2026-12-26.3',
        readdir: () => ['icon.ico'],
        exists: (p) => p === `${resDir}\\icon.ico`,
        copyFile: () => {
          throw new Error('EACCES');
        },
      }),
    ).toBe(`${resDir}\\icon.ico`);
    expect(
      resolveWindowsShortcutIcon({
        resourcesPath: resDir,
        version: '2026-12-26.3',
        readdir: () => [],
        exists: () => false,
      }),
    ).toBeUndefined();

    // Ownership checks: matches expected exe, matching AUMI, or NSIS old-install retargeted exe, never unrelated apps.
    expect(isHarnessRelayShortcut({ target: exe }, exe, appId)).toBe(true);
    expect(isHarnessRelayShortcut({ target: 'C:\\Some\\Other.exe', appUserModelId: appId }, exe, appId)).toBe(true);
    expect(
      isHarnessRelayShortcut({ target: 'C:\\Users\\Alice\\AppData\\Local\\Temp\\ns42.tmp\\old-install\\Harness Relay.exe' }, exe, appId),
    ).toBe(true);
    expect(isHarnessRelayShortcut({ target: 'C:\\Program Files\\Other\\Harness Relay.exe' }, exe, appId)).toBe(false);
    expect(isHarnessRelayShortcut({ target: 'C:\\Windows\\notepad.exe', appUserModelId: 'com.other.app' }, exe, appId)).toBe(false);

    const freshIcon = `${resDir}\\icon-2026.1226.3-98765.ico`;
    // Repairs shortcut still pointing at Harness Relay.exe,0 (poisoned Explorer icon cache key).
    expect(
      planWindowsShortcutRepair({
        exists: true,
        details: { target: exe, icon: exe, iconIndex: 0, appUserModelId: appId },
        expectedExe: exe,
        expectedIcon: freshIcon,
        expectedAppId: appId,
        iconExists: () => true,
      }),
    ).toEqual({
      action: 'repair',
      update: {
        target: exe,
        cwd: 'C:\\Users\\Alice\\AppData\\Local\\Programs\\harness-relay',
        icon: freshIcon,
        iconIndex: 0,
        appUserModelId: appId,
      },
    });
    // Repairs shortcut pointing at a missing/old versioned .ico, non-zero iconIndex, retargeted exe, or missing AUMI.
    expect(
      planWindowsShortcutRepair({
        exists: true,
        details: { target: exe, icon: freshIcon, iconIndex: 0, appUserModelId: appId },
        expectedExe: exe,
        expectedIcon: freshIcon,
        expectedAppId: appId,
        iconExists: () => false,
      }).action,
    ).toBe('repair');
    expect(
      planWindowsShortcutRepair({
        exists: true,
        details: { target: exe, icon: freshIcon, iconIndex: 1, appUserModelId: appId },
        expectedExe: exe,
        expectedIcon: freshIcon,
        expectedAppId: appId,
        iconExists: () => true,
      }).action,
    ).toBe('repair');
    expect(
      planWindowsShortcutRepair({
        exists: true,
        details: {
          target: 'C:\\Users\\Alice\\AppData\\Local\\Temp\\ns99.tmp\\old-install\\Harness Relay.exe',
          icon: '',
          appUserModelId: appId,
        },
        expectedExe: exe,
        expectedIcon: freshIcon,
        expectedAppId: appId,
        iconExists: () => true,
      }).action,
    ).toBe('repair');
    expect(
      planWindowsShortcutRepair({
        exists: true,
        details: { target: exe, icon: freshIcon, iconIndex: 0, appUserModelId: '' },
        expectedExe: exe,
        expectedIcon: freshIcon,
        expectedAppId: appId,
        iconExists: () => true,
      }).action,
    ).toBe('repair');

    // Healthy shortcut is a no-op (idempotent).
    expect(
      planWindowsShortcutRepair({
        exists: true,
        details: { target: exe, icon: freshIcon, iconIndex: 0, appUserModelId: appId },
        expectedExe: exe,
        expectedIcon: freshIcon,
        expectedAppId: appId,
        iconExists: () => true,
      }),
    ).toEqual({ action: 'ok' });

    // Missing shortcut (user deleted it) or unrelated shortcut is always skipped.
    expect(
      planWindowsShortcutRepair({
        exists: false,
        expectedExe: exe,
        expectedIcon: freshIcon,
        expectedAppId: appId,
      }),
    ).toEqual({ action: 'skip' });
    expect(
      planWindowsShortcutRepair({
        exists: true,
        details: { target: 'C:\\Tools\\Custom.exe', icon: 'C:\\Tools\\Custom.exe', iconIndex: 0 },
        expectedExe: exe,
        expectedIcon: freshIcon,
        expectedAppId: appId,
      }),
    ).toEqual({ action: 'skip' });
    expect(shortcutRepairAction({ exists: true, owned: true, targetMatches: true, iconIsFreshIco: true, aumiMatches: true })).toBe('ok');

    // Candidate deduplication: local desktop matches profile desktop (3 paths), OneDrive desktop differs (4 paths).
    expect(
      windowsShortcutCandidates({
        desktopDir: 'C:\\Users\\Alice\\Desktop',
        profileDir: 'C:\\Users\\Alice',
        appDataDir: 'C:\\Users\\Alice\\AppData\\Roaming',
      }),
    ).toEqual([
      'C:\\Users\\Alice\\Desktop\\Harness Relay.lnk',
      'C:\\Users\\Alice\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Harness Relay.lnk',
      'C:\\Users\\Alice\\AppData\\Roaming\\Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar\\Harness Relay.lnk',
    ]);
    expect(
      windowsShortcutCandidates({
        desktopDir: 'C:\\Users\\Alice\\OneDrive\\Desktop',
        profileDir: 'C:\\Users\\Alice',
        appDataDir: 'C:\\Users\\Alice\\AppData\\Roaming',
      }),
    ).toHaveLength(4);
    expect(ie4uinitExe({ SystemRoot: 'D:\\Win' })).toBe('D:\\Win\\System32\\ie4uinit.exe');
    expect(ie4uinitExe({})).toBe('C:\\Windows\\System32\\ie4uinit.exe');
  });
});

describe("the server's log", () => {
  const settle = () => new Promise((r) => setTimeout(r, 50));

  it('starts over, keeping the previous one as .old, when it grows too big while the server runs', async () => {
    const file = join(dir, 'logs', 'server.log');
    const log = new ServerLog(file, 100);
    log.open('--- start ---\n');
    log.write('a'.repeat(60));
    log.write('b'.repeat(60)); // past the limit: a new file
    log.close();
    await settle();
    expect(readFileSync(`${file}.old`, 'utf8')).toBe(`--- start ---\n${'a'.repeat(60)}`);
    expect(readFileSync(file, 'utf8')).toBe('b'.repeat(60));
  });

  it('starts over at a start when the file is too big already, and appends otherwise', async () => {
    const file = join(dir, 'logs2', 'server.log');
    mkdirSync(join(dir, 'logs2'));
    writeFileSync(file, 'x'.repeat(150));
    const log = new ServerLog(file, 100);
    log.open('--- one ---\n');
    log.close();
    log.open('--- two ---\n');
    log.close();
    await settle();
    expect(readFileSync(`${file}.old`, 'utf8')).toBe('x'.repeat(150));
    expect(readFileSync(file, 'utf8')).toBe('--- one ---\n--- two ---\n');
  });

  it("puts a line of the app's own on a line of its own, whatever the server's output was cut at", async () => {
    const file = join(dir, 'logs3', 'server.log');
    const log = new ServerLog(file);
    log.open('--- start ---\n');
    log.line('one');
    log.write('Harness Relay API listen');
    log.line('two');
    log.write('ing\n');
    log.line('three');
    log.close();
    await settle();
    expect(readFileSync(file, 'utf8')).toBe('--- start ---\none\nHarness Relay API listen\ntwo\ning\nthree\n');
  });

  it('gives up quietly when it cannot be written, instead of failing the app', async () => {
    const blocked = join(dir, 'not-a-folder');
    writeFileSync(blocked, '');
    const log = new ServerLog(join(blocked, 'server.log'));
    expect(() => log.open('header\n')).not.toThrow();
    expect(() => log.write('output\n')).not.toThrow();
    await settle(); // a stream error would surface here as an uncaught exception
    log.close();
  });
});

describe("the chat window's browser folder", () => {
  it('is a folder of its own, made before the server starts, and an old sign-in beside it is removed', () => {
    const userData = join(dir, 'user-data');
    mkdirSync(join(userData, 'Local Storage', 'leveldb'), { recursive: true });
    writeFileSync(join(userData, 'Cookies'), 'old cookie');
    writeFileSync(join(userData, 'desktop.json'), '{}');
    mkdirSync(join(userData, 'data'));
    const browser = prepareBrowserDir(userData);
    expect(browser).toBe(browserDir(userData));
    expect(browser).toBe(join(userData, 'browser'));
    expect(existsSync(browser)).toBe(true);
    for (const name of LEGACY_SIGN_IN) expect(existsSync(join(userData, name)), name).toBe(false);
    // The app's settings and the server's data stay.
    expect(existsSync(join(userData, 'desktop.json'))).toBe(true);
    expect(existsSync(join(userData, 'data'))).toBe(true);
    prepareBrowserDir(userData); // again: nothing to remove
  });
});

describe('the packaged apps electron-builder leaves (desktop/scripts/check-package.ts)', () => {
  it('finds the Mac, Windows and Linux apps, and of a universal Mac app only the result', () => {
    const out = join(dir, 'release');
    const make = (path: string) => mkdirSync(join(out, path), { recursive: true });
    make('mac-universal/Harness Relay.app/Contents');
    make('mac-universal-x64-temp/Harness Relay.app/Contents');
    make('mac-arm64/Harness Relay.app/Contents');
    make('win-unpacked');
    writeFileSync(join(out, 'win-unpacked', 'Harness Relay.exe'), '');
    make('linux-unpacked');
    writeFileSync(join(out, 'linux-unpacked', 'harness-relay'), '');
    make('.icon-icns');
    writeFileSync(join(out, 'Harness-Relay-2026-11-10-mac-universal.dmg'), '');
    const apps = packagedApps(out);
    expect(apps.map((a) => a.fuses).sort()).toEqual(
      [
        join(out, 'linux-unpacked', 'harness-relay'),
        join(out, 'mac-universal', 'Harness Relay.app'),
        join(out, 'win-unpacked', 'Harness Relay.exe'),
      ].sort(),
    );
    const mac = apps.find((a) => a.universal)!;
    expect(mac.exe).toBe(join(out, 'mac-universal', 'Harness Relay.app', 'Contents', 'MacOS', 'Harness Relay'));
    expect(mac.resources).toBe(join(out, 'mac-universal', 'Harness Relay.app', 'Contents', 'Resources'));
    expect(apps.find((a) => a.exe.endsWith('.exe'))!.resources).toBe(join(out, 'win-unpacked', 'resources'));
  });
});

describe("the app folder's package.json", () => {
  it('names the app, so its folders are called Harness Relay, and runs main.cjs', () => {
    const m = appManifest({ version: '1.2.3', description: 'd', license: 'SUL-1.0' });
    expect(m).toMatchObject({
      name: 'harness-relay',
      productName: 'Harness Relay',
      desktopName: 'harness-relay.desktop',
      version: '1.2.3',
      main: 'main.cjs',
      license: 'SUL-1.0',
    });
  });
});

describe("the desktop app's decisions", () => {
  it('opens the chat signed in, with a link for its own server only', () => {
    expect(chatAddress('http://127.0.0.1:8787', 'http://127.0.0.1:8787/#code=ABCD2345')).toBe('http://127.0.0.1:8787/#code=ABCD2345');
    expect(chatAddress('http://127.0.0.1:8787', undefined)).toBe('http://127.0.0.1:8787');
    expect(chatAddress('http://127.0.0.1:8787', 'https://evil.example/#code=x')).toBe('http://127.0.0.1:8787');
    expect(chatAddress('http://127.0.0.1:8787', 'http://127.0.0.1:87870/#code=x')).toBe('http://127.0.0.1:8787');
  });

  it('notifies of a server that stopped by itself after it ran, not of one that could not start or was stopped', () => {
    const running = { kind: 'running', url: 'http://127.0.0.1:8787', port: 8787 } as const;
    const crashed = { kind: 'stopped', error: { kind: 'exited', code: 1, log: '' } } as const;
    expect(crashNotice(running, crashed, false)).toBe(true);
    expect(crashNotice(running, crashed, true)).toBe(false); // quitting
    expect(crashNotice({ kind: 'starting' }, crashed, false)).toBe(false); // a dialog explains it
    expect(crashNotice({ kind: 'stopping' }, { kind: 'stopped' }, false)).toBe(false);
    expect(crashNotice(running, { kind: 'stopped', error: { kind: 'port-in-use', port: 8787 } }, false)).toBe(false);
  });

  it("shows the chat's window, or starts the server, when opened again", () => {
    expect(reopenAction('running')).toBe('open');
    expect(reopenAction('stopped')).toBe('start');
    expect(reopenAction('starting')).toBe('none');
    expect(reopenAction('stopping')).toBe('none');
  });

  it("keeps the window's pages on the server, and sends other links to the browser", () => {
    const server = 'http://127.0.0.1:8787';
    expect(linkAction('http://127.0.0.1:8787/#/c/123', server)).toBe('in-app');
    expect(linkAction('http://127.0.0.1:8787/api/conversations/1/download?path=a.pdf', server)).toBe('in-app');
    expect(linkAction('https://gist.github.com/abc', server)).toBe('external');
    expect(linkAction('mailto:someone@example.com', server)).toBe('external');
    expect(linkAction('http://127.0.0.1:9999/', server)).toBe('external'); // another port is another site (AgentsView)
    expect(linkAction('http://localhost:8787/', server)).toBe('external');
    for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,hi', 'not a url', 'chrome://settings']) {
      expect(linkAction(url, server), url).toBe('deny');
    }
  });

  it('lets only the server’s pages use the microphone (no camera), write to the clipboard and go full screen', () => {
    const server = 'http://127.0.0.1:8787';
    expect(permissionAllowed('media', 'http://127.0.0.1:8787/#/', server, ['audio'])).toBe(true);
    expect(permissionAllowed('media', 'http://127.0.0.1:8787/#/', server, ['audio', 'video'])).toBe(false);
    expect(permissionAllowed('media', 'http://127.0.0.1:8787/#/', server, [])).toBe(false);
    expect(permissionAllowed('clipboard-sanitized-write', 'http://127.0.0.1:8787/', server)).toBe(true);
    // A video's own full-screen button (Electron asks the permission handler for it).
    expect(permissionAllowed('fullscreen', 'http://127.0.0.1:8787/#/c/1', server)).toBe(true);
    expect(permissionAllowed('fullscreen', 'https://evil.example/', server)).toBe(false);
    // Notifications when agents finish or need you (Settings → Notifications), from its own pages only.
    expect(permissionAllowed('notifications', 'http://127.0.0.1:8787/#/', server)).toBe(true);
    expect(permissionAllowed('notifications', 'https://evil.example/', server)).toBe(false);
    // Meeting notes: display-capture (system audio / tab audio) from its own pages only.
    expect(permissionAllowed('display-capture', 'http://127.0.0.1:8787/#/c/1', server)).toBe(true);
    expect(permissionAllowed('display-capture', 'https://evil.example/', server)).toBe(false);
    expect(displayMediaDecision('http://127.0.0.1:8787/#/c/1', server, 'darwin')).toBe('loopback');
    expect(displayMediaDecision('http://127.0.0.1:8787/#/c/1', server, 'win32')).toBe('loopback');
    expect(displayMediaDecision('http://127.0.0.1:8787/#/c/1', server, 'linux')).toBe('video-only');
    expect(displayMediaDecision('https://evil.example/', server, 'darwin')).toBe('deny');
    expect(displayMediaDecision('http://127.0.0.1:8787/#/c/1', undefined, 'darwin')).toBe('deny');
    for (const p of ['geolocation', 'clipboard-read', 'openExternal', 'pointerLock']) {
      expect(permissionAllowed(p, 'http://127.0.0.1:8787/', server), p).toBe(false);
    }
    expect(permissionAllowed('media', 'https://evil.example/', server, ['audio'])).toBe(false);
    expect(permissionAllowed('media', undefined, server, ['audio'])).toBe(false);
  });

  it('answers a permission check for media without a kind as one for the microphone, and none without a server', () => {
    const server = 'http://127.0.0.1:8787';
    expect(permissionChecked('media', 'http://127.0.0.1:8787', server)).toBe(true);
    expect(permissionChecked('media', 'http://127.0.0.1:8787', server, 'audio')).toBe(true);
    expect(permissionChecked('media', 'http://127.0.0.1:8787', server, 'video')).toBe(false);
    expect(permissionChecked('media', 'http://127.0.0.1:8787', undefined)).toBe(false); // the server stopped
    expect(permissionChecked('geolocation', 'http://127.0.0.1:8787', server)).toBe(false);
    // Notifications' permission, as the page reads it (Notification.permission), for its own pages.
    expect(permissionChecked('notifications', 'http://127.0.0.1:8787', server)).toBe(true);
    expect(permissionChecked('notifications', 'https://evil.example', server)).toBe(false);
  });

  it("answers a meeting's display request with the system's audio, through macOS's own picker on macOS 15 and later", () => {
    // macOS's own picker (ScreenCaptureKit) from macOS 15, as Electron's isDisplayMediaSystemPickerAvailable().
    expect(macSystemPickerAvailable('darwin', '26.6.2')).toBe(true);
    expect(macSystemPickerAvailable('darwin', '15.0')).toBe(true);
    expect(macSystemPickerAvailable('darwin', '14.7.1')).toBe(false);
    expect(macSystemPickerAvailable('darwin', '13.6')).toBe(false);
    expect(macSystemPickerAvailable('darwin', '')).toBe(false);
    expect(macSystemPickerAvailable('win32', '10.0.26100')).toBe(false);
    expect(macSystemPickerAvailable('linux', '6.8.0')).toBe(false);
    // The video source Electron's own useSystemPicker answers with (window -4), a new id each time.
    const first = macSystemPickerSource();
    const second = macSystemPickerSource();
    expect(first.id).toMatch(/^window:-4:-\d+$/);
    expect(second.id).toMatch(/^window:-4:-\d+$/);
    expect(second.id).not.toBe(first.id);
    expect(first.name).toBe('');
    // The system's audio goes with the video whenever it may: useSystemPicker answered with the video alone,
    // so no audio track ever arrived on macOS 15 and later.
    expect(displayStreams(first, true)).toEqual({ video: first, audio: 'loopback' });
    expect(displayStreams(first, false)).toEqual({ video: first });
    expect(displayStreams({ id: 'screen:1:0', name: 'Display 1' }, true)).toEqual({
      video: { id: 'screen:1:0', name: 'Display 1' },
      audio: 'loopback',
    });
  });

  it('normalizes display picker sources, parses title signals, and renders safe picker HTML', () => {
    const img = (url: string) => ({ isEmpty: () => !url, toDataURL: () => url });
    const sources = toPickerSources(
      [
        { id: 'screen:1:0', name: 'Entire Screen', thumbnail: img('data:image/png;base64,AAA') },
        {
          id: 'window:42:0',
          name: 'Google Meet - Chrome',
          thumbnail: img('data:image/png;base64,BBB'),
          appIcon: img('data:image/png;base64,CCC'),
        },
        { id: 'window:43:0', name: '   ', thumbnail: img('data:image/png;base64,DDD') },
        { id: 'window:44:0', name: 'Choose what to capture', thumbnail: img('data:image/png;base64,EEE') },
      ],
      'Choose what to capture',
    );
    expect(sources).toEqual([
      { id: 'screen:1:0', name: 'Entire Screen', kind: 'screen', thumbnail: 'data:image/png;base64,AAA' },
      {
        id: 'window:42:0',
        name: 'Google Meet - Chrome',
        kind: 'window',
        thumbnail: 'data:image/png;base64,BBB',
        icon: 'data:image/png;base64,CCC',
      },
    ]);

    expect(parsePickerTitle(`${PICK_TITLE_PREFIX}window:42:0`)).toEqual({ kind: 'pick', id: 'window:42:0' });
    expect(parsePickerTitle(PICK_TITLE_PREFIX)).toEqual({ kind: 'cancel' });
    expect(parsePickerTitle(CANCEL_TITLE)).toEqual({ kind: 'cancel' });
    expect(parsePickerTitle('Choose what to capture')).toBeNull();

    const html = renderPickerHtml({
      dark: true,
      labels: {
        title: 'Choose <script>alert(1)</script>',
        screens: 'Screens',
        windows: 'Windows',
        share: 'Start capture',
        cancel: 'Cancel',
        empty: 'None',
        audioNote: 'System audio included',
      },
    });
    expect(html).toContain("default-src 'none'");
    expect(html).toContain('Choose &lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('Choose <script>');
    expect(html).toContain('System audio included');
    // The app's colours, primary button and focus ring (design/design-language.md §2), the labels' language.
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('background: #ececec');
    expect(html).not.toContain('#141415');
    expect(html).toContain('outline: 2px solid #2563eb');
    expect(
      renderPickerHtml({
        dark: false,
        lang: 'zh-TW',
        labels: { title: 'x', screens: 's', windows: 'w', share: 'go', cancel: 'c', empty: 'e' },
      }),
    ).toContain('<html lang="zh-TW">');

    // Untrusted window names with script-closing tags and Unicode line separators must be safely escaped.
    const script = buildPickerInitScript({
      sources: [
        ...sources,
        {
          id: 'window:99:0',
          name: '</script><img src=x onerror=alert(1)>\u2028\u2029',
          kind: 'window',
          thumbnail: 'data:image/jpeg;base64,ZZZ',
        },
      ],
      labels: {
        title: 'Choose',
        screens: 'Screens',
        windows: 'Windows',
        share: 'Start',
        cancel: 'Cancel',
        empty: 'None',
      },
    });
    expect(script).toContain('\\u003c/script\\u003e\\u003cimg');
    expect(script).not.toContain('</script>');
    expect(script).toContain('\\u2028\\u2029');
  });

  it('picks a display source via modal BrowserWindow and handles cancel, close, and unknown ids', async () => {
    const img = (url: string) => ({ isEmpty: () => !url, toDataURL: () => url });
    const rawSources = [
      { id: 'screen:1:0', name: 'Display 1', thumbnail: img('data:image/png;base64,AAA'), appIcon: null },
      { id: 'window:2:0', name: 'Slides', thumbnail: img('data:image/png;base64,BBB'), appIcon: null },
    ];
    const labels = { title: 'Pick', screens: 'Screens', windows: 'Windows', share: 'Share', cancel: 'Cancel', empty: 'None' };

    function makeFakeWindow(behavior: (w: EventEmitter & { webContents: EventEmitter }) => void) {
      return class FakeWin extends EventEmitter {
        webContents = Object.assign(new EventEmitter(), {
          setWindowOpenHandler: () => undefined,
          executeJavaScript: async () => undefined,
        });
        destroyed = false;
        setMenuBarVisibility() {}
        show() {}
        focus() {}
        isDestroyed() {
          return this.destroyed;
        }
        close() {
          this.destroyed = true;
          this.emit('closed');
        }
        async loadURL() {
          queueMicrotask(() => {
            this.webContents.emit('did-finish-load');
            behavior(this);
          });
        }
      };
    }

    const picked = await pickDisplaySource({
      BrowserWindow: makeFakeWindow((w) => w.emit('page-title-updated', { preventDefault() {} }, `${PICK_TITLE_PREFIX}window:2:0`)),
      sources: rawSources,
      labels,
      dark: false,
    });
    expect(picked?.id).toBe('window:2:0');

    const cancelled = await pickDisplaySource({
      BrowserWindow: makeFakeWindow((w) => w.emit('page-title-updated', { preventDefault() {} }, CANCEL_TITLE)),
      sources: rawSources,
      labels,
      dark: false,
    });
    expect(cancelled).toBeNull();

    const closed = await pickDisplaySource({
      BrowserWindow: makeFakeWindow((w) => w.emit('closed')),
      sources: rawSources,
      labels,
      dark: false,
    });
    expect(closed).toBeNull();

    const unknown = await pickDisplaySource({
      BrowserWindow: makeFakeWindow((w) => w.emit('page-title-updated', { preventDefault() {} }, `${PICK_TITLE_PREFIX}window:999:0`)),
      sources: rawSources,
      labels,
      dark: false,
    });
    expect(unknown).toBeNull();
  });

  it("keeps the picker's window to its own page, fills it again on each load, and gives up when it cannot", async () => {
    const img = (url: string) => ({ isEmpty: () => !url, toDataURL: () => url });
    const rawSources = [
      { id: 'screen:1:0', name: 'Display 1', thumbnail: img('data:image/png;base64,AAA'), appIcon: null },
      { id: 'window:2:0', name: 'Slides', thumbnail: img('data:image/png;base64,BBB'), appIcon: null },
    ];
    const labels = { title: 'Pick', screens: 'Screens', windows: 'Windows', share: 'Share', cancel: 'Cancel', empty: 'None' };
    type Fake = EventEmitter & {
      options: Record<string, unknown>;
      webContents: EventEmitter & { scripts: string[]; openHandler?: () => { action: string } };
      urls: string[];
      closed: boolean;
      close(): void;
    };
    const made: Fake[] = [];
    function fakeWindow(o: { load?: (w: Fake) => void; exec?: () => Promise<unknown>; loadFails?: boolean }) {
      return class FakeWin extends EventEmitter {
        options: Record<string, unknown>;
        urls: string[] = [];
        closed = false;
        webContents = Object.assign(new EventEmitter(), {
          scripts: [] as string[],
          openHandler: undefined as undefined | (() => { action: string }),
          setWindowOpenHandler(h: () => { action: string }) {
            this.openHandler = h;
          },
          executeJavaScript: async (code: string) => {
            this.webContents.scripts.push(code);
            return o.exec ? o.exec() : undefined;
          },
        });
        constructor(options: Record<string, unknown>) {
          super();
          this.options = options;
          made.push(this as unknown as Fake);
        }
        setMenuBarVisibility() {}
        show() {}
        focus() {}
        isDestroyed() {
          return this.closed;
        }
        close() {
          if (this.closed) return;
          this.closed = true;
          this.emit('closed');
        }
        async loadURL(url: string) {
          this.urls.push(url);
          if (o.loadFails) throw new Error('load failed');
          queueMicrotask(() => o.load?.(this as unknown as Fake));
        }
      };
    }

    // Its window: sandboxed, no Node, isolated, modal to the chat's window, in the app's colours; its page a
    // data: URL in the labels' language, with no way to open or go anywhere else.
    const picking = pickDisplaySource({
      BrowserWindow: fakeWindow({
        load: (w) => {
          w.webContents.emit('did-finish-load');
          // Reloaded (View → Reload, or a key): filled again, not left empty.
          w.webContents.emit('did-finish-load');
          queueMicrotask(() => w.emit('page-title-updated', { preventDefault() {} }, `${PICK_TITLE_PREFIX}screen:1:0`));
        },
      }),
      parent: { isDestroyed: () => false },
      sources: rawSources,
      labels,
      dark: true,
      lang: 'zh-TW',
    });
    const win = made.at(-1)!;
    expect(win.options).toMatchObject({
      modal: true,
      show: false,
      backgroundColor: '#212121',
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    expect(win.webContents.openHandler?.()).toEqual({ action: 'deny' });
    for (const event of ['will-navigate', 'will-redirect']) {
      let prevented = false;
      win.webContents.emit(event, { preventDefault: () => (prevented = true) });
      expect(prevented).toBe(true);
    }
    expect((await picking)?.id).toBe('screen:1:0');
    expect(win.urls).toHaveLength(1);
    expect(win.urls[0]).toMatch(/^data:text\/html;charset=utf-8,/);
    expect(decodeURIComponent(win.urls[0]!)).toContain('<html lang="zh-TW">');
    expect(win.webContents.scripts).toHaveLength(2);
    expect(win.closed).toBe(true);

    // The page could not be loaded, could not be filled, or its renderer crashed: nothing picked, the window closed.
    for (const o of [
      { loadFails: true },
      { load: (w: Fake) => w.webContents.emit('did-finish-load'), exec: () => Promise.reject(new Error('gone')) },
      { load: (w: Fake) => w.webContents.emit('render-process-gone') },
    ]) {
      const result = await pickDisplaySource({ BrowserWindow: fakeWindow(o), sources: rawSources, labels, dark: false });
      expect(result).toBeNull();
      expect(made.at(-1)!.closed).toBe(true);
    }
    // Without the chat's window it is not modal; with no source to list it opens nothing.
    void pickDisplaySource({ BrowserWindow: fakeWindow({}), sources: rawSources, labels, dark: false });
    expect(made.at(-1)!.options).toMatchObject({ modal: false, backgroundColor: '#ffffff' });
    made.at(-1)!.close();
    const count = made.length;
    expect(await pickDisplaySource({ BrowserWindow: fakeWindow({}), sources: [], labels, dark: false })).toBeNull();
    expect(made).toHaveLength(count);
  });

  it("takes Wayland's own choice on Linux, and lists the screens and windows to choose from elsewhere", () => {
    expect(chosenWithoutPicker('linux', ['portal'])).toBe('portal');
    expect(chosenWithoutPicker('linux', ['a', 'b'])).toBeUndefined();
    expect(chosenWithoutPicker('linux', [])).toBeUndefined();
    expect(chosenWithoutPicker('win32', ['only'])).toBeUndefined();
    expect(chosenWithoutPicker('darwin', ['only'])).toBeUndefined();
  });

  describe("guarding a window's pages", () => {
    /** A window's contents: records its handlers, so the test can play Electron's part. */
    function fakeContents() {
      const contents = Object.assign(new EventEmitter(), {
        openHandler: undefined as undefined | ((d: { url: string }) => { action: string; overrideBrowserWindowOptions?: object }),
        setWindowOpenHandler(fn: (d: { url: string }) => { action: 'allow'; overrideBrowserWindowOptions?: object } | { action: 'deny' }) {
          contents.openHandler = fn;
        },
      });
      return contents;
    }
    const navigate = (contents: EventEmitter, event: 'will-navigate' | 'will-redirect', url: string) => {
      let prevented = false;
      contents.emit(event, { preventDefault: () => (prevented = true) }, url);
      return prevented;
    };

    function setup(running = true) {
      const server = running ? 'http://127.0.0.1:8787' : undefined;
      const opened: string[] = [];
      const contents = fakeContents();
      const o = {
        serverUrl: () => server,
        openExternal: (url: string) => void opened.push(url),
        windowOptions: () => ({ title: 'Harness Relay' }),
      };
      guardContents(contents, o);
      return { contents, opened };
    }

    it("opens the server's own pages in a window of the app, others in the browser, the rest nowhere", () => {
      const { contents, opened } = setup();
      expect(contents.openHandler!({ url: 'http://127.0.0.1:8787/api/conversations/1/download?path=a.pdf' })).toEqual({
        action: 'allow',
        overrideBrowserWindowOptions: { title: 'Harness Relay' },
      });
      expect(contents.openHandler!({ url: 'https://example.com/' })).toEqual({ action: 'deny' });
      expect(contents.openHandler!({ url: 'file:///etc/passwd' })).toEqual({ action: 'deny' });
      expect(opened).toEqual(['https://example.com/']);
    });

    it("opens an app preview's own tab in the browser, and no blank page", () => {
      const { contents, opened } = setup();
      // The preview panel's New tab: its single-use address, on a host of its own, goes to the default
      // browser. A blank page to send there later is refused (window.open() answers null), which is why
      // the page opens the address itself in the app's window (src/web/appPreview.ts, openPreviewTab).
      const tab = 'http://p-' + 'a'.repeat(48) + '.localhost:8787/.relay-preview/open/' + 'b'.repeat(64);
      expect(contents.openHandler!({ url: tab })).toEqual({ action: 'deny' });
      expect(contents.openHandler!({ url: 'about:blank' })).toEqual({ action: 'deny' });
      expect(contents.openHandler!({ url: '' })).toEqual({ action: 'deny' });
      expect(opened).toEqual([tab]);
    });

    it('stops navigations and redirects away from the server, sending web pages to the browser', () => {
      const { contents, opened } = setup();
      expect(navigate(contents, 'will-navigate', 'http://127.0.0.1:8787/#/c/2')).toBe(false);
      expect(navigate(contents, 'will-navigate', 'https://example.com/')).toBe(true);
      expect(navigate(contents, 'will-redirect', 'https://evil.example/')).toBe(true);
      expect(navigate(contents, 'will-navigate', 'javascript:alert(1)')).toBe(true);
      expect(opened).toEqual(['https://example.com/', 'https://evil.example/']);
    });

    it('keeps in-preview redirects inside the frame and blocks external redirects without opening a browser', () => {
      const { contents, opened } = setup();
      const origin = 'http://p-' + 'a'.repeat(32) + '.localhost:8787';
      const redirect = (url: string) => {
        let prevented = false;
        contents.emit(
          'will-redirect',
          {
            isMainFrame: false,
            frame: { url: origin + '/' },
            url,
            preventDefault: () => {
              prevented = true;
            },
          },
          url,
        );
        return prevented;
      };
      expect(redirect(origin + '/account')).toBe(false);
      expect(redirect('https://example.com/')).toBe(true);
      expect(opened).toEqual([]);
    });

    it('guards the windows a page opens too', () => {
      const { contents, opened } = setup();
      const child = fakeContents();
      contents.emit('did-create-window', { webContents: child });
      expect(navigate(child, 'will-navigate', 'https://example.com/')).toBe(true);
      expect(child.openHandler!({ url: 'file:///etc/hosts' })).toEqual({ action: 'deny' });
      expect(opened).toEqual(['https://example.com/']);
    });

    it('lets nothing through while the server does not run', () => {
      const { contents, opened } = setup(false);
      expect(navigate(contents, 'will-navigate', 'http://127.0.0.1:8787/')).toBe(true);
      expect(contents.openHandler!({ url: 'https://example.com/' })).toEqual({ action: 'deny' });
      expect(opened).toEqual([]);
    });
  });

  it('knows a start at login', () => {
    expect(startedAtLogin(['/app', HIDDEN_ARG], 'win32', false)).toBe(true);
    expect(startedAtLogin(['/app'], 'linux', false)).toBe(false);
    expect(startedAtLogin(['/app'], 'darwin', true)).toBe(true);
    expect(startedAtLogin(['/app'], 'win32', true)).toBe(false); // only macOS reports it
  });

  it('starts the installed app at login, the AppImage by its own file, and an unpackaged one with its folder', () => {
    const base = { execPath: '/opt/Harness Relay/harness-relay', packaged: true, appPath: '/opt/Harness Relay/resources/app.asar' };
    expect(launchCommand(base)).toEqual(['/opt/Harness Relay/harness-relay']);
    expect(launchCommand({ ...base, execPath: '/tmp/.mount_x/harness-relay', appImage: '/home/me/Harness-Relay.AppImage' })).toEqual([
      '/home/me/Harness-Relay.AppImage',
    ]);
    expect(
      launchCommand({ execPath: '/repo/desktop/node_modules/electron/dist/electron', packaged: false, appPath: '/repo/desktop/build/app' }),
    ).toEqual(['/repo/desktop/node_modules/electron/dist/electron', '/repo/desktop/build/app']);
  });

  it('answers to the tailnet name Tailscale reports, else the last one seen (Tailscale not connected yet at login)', () => {
    expect(tailnetName('now.ts.net', 'before.ts.net')).toBe('now.ts.net');
    expect(tailnetName(undefined, 'before.ts.net')).toBe('before.ts.net');
    expect(tailnetName(undefined, undefined)).toBeUndefined();
  });

  it('restarts the server for a tailnet name it does not answer to yet', () => {
    expect(needsRestartFor('My-Mac.tail1.ts.net', ['my-mac.tail1.ts.net'])).toBe(false);
    expect(needsRestartFor('my-mac.tail1.ts.net', [])).toBe(true);
    expect(needsRestartFor('my-mac.tail1.ts.net', undefined)).toBe(false); // no server: it starts with the name
  });
});
