// Native Host OS driver for Labs → Host Desktop Co-pilot (macOS native Swift helper + screencapture).
// Security:
// - Fixed Swift source string hashed with SHA-256 (never interpolates user input into source or shell).
// - Compiled lazily once into `<dataDir>/host-copilot/` via `runProcess` (`swiftc`).
// - Invoked strictly via `runProcess` with JSON on stdin and JSON on stdout (zero shell, zero open ports).
// - Screenshots capture strictly the authorized window ID (`screencapture -x -o -l <windowId>`),
//   and temporary files are deleted immediately after reading.

import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HostCopilotBounds, HostCopilotElement, HostCopilotWindow } from '../shared/types';
import { hostAppDenyReason } from '../shared/hostCopilot';
import { macGuiSession } from './browser/handover';
import { findOnPath } from './executable';
import { runProcess } from './process';

export interface HostDriverPermissions {
  accessibility: boolean;
  screenRecording: boolean;
  guiSession: boolean;
  helperReady: boolean;
}

export interface HostWindowCapture {
  dataUrl: string;
  mimeType: string;
  width: number;
  height: number;
}

export interface HostOsDriver {
  readonly platform: NodeJS.Platform;
  readonly supported: boolean;
  readonly unsupportedReason?: string;
  probe(): Promise<HostDriverPermissions>;
  listWindows(): Promise<HostCopilotWindow[]>;
  inspectWindow(pid: number, windowId: number, maxElements?: number): Promise<HostCopilotElement[]>;
  captureWindow(windowId: number, bounds: HostCopilotBounds): Promise<HostWindowCapture | undefined>;
  focusApp(pid: number): Promise<void>;
  click(x: number, y: number, opts?: { button?: 'left' | 'right'; double?: boolean }): Promise<void>;
  typeText(text: string, opts?: { submit?: boolean }): Promise<void>;
  pressHotkey(keys: string): Promise<void>;
  scroll(x: number, y: number, deltaY: number): Promise<void>;
}

/**
 * Fixed macOS native helper source (AppKit + ApplicationServices + CoreGraphics).
 * Reads a single JSON command from stdin and prints a single JSON result to stdout.
 */
const MAC_HELPER_SWIFT = String.raw`
import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

struct Cmd: Decodable {
  let op: String
  let pid: Int32?
  let windowId: Int?
  let maxElements: Int?
  let x: Double?
  let y: Double?
  let button: String?
  let doubleClick: Bool?
  let text: String?
  let submit: Bool?
  let keys: String?
  let deltaY: Int32?
}

func emit(_ obj: Any) {
  if let data = try? JSONSerialization.data(withJSONObject: obj, options: []),
     let str = String(data: data, encoding: .utf8) {
    print(str)
  } else {
    print("{\"ok\":false,\"error\":\"json encode failed\"}")
  }
}

func axString(_ el: AXUIElement, _ attr: String) -> String {
  var ref: CFTypeRef?
  let err = AXUIElementCopyAttributeValue(el, attr as CFString, &ref)
  if err == .success, let s = ref as? String { return s }
  return ""
}

func axBool(_ el: AXUIElement, _ attr: String, defaultVal: Bool = true) -> Bool {
  var ref: CFTypeRef?
  let err = AXUIElementCopyAttributeValue(el, attr as CFString, &ref)
  if err == .success, let n = ref as? NSNumber { return n.boolValue }
  return defaultVal
}

func axBounds(_ el: AXUIElement) -> [String: Double]? {
  var posRef: CFTypeRef?
  var sizeRef: CFTypeRef?
  guard AXUIElementCopyAttributeValue(el, kAXPositionAttribute as CFString, &posRef) == .success,
        AXUIElementCopyAttributeValue(el, kAXSizeAttribute as CFString, &sizeRef) == .success,
        let posVal = posRef, let sizeVal = sizeRef,
        CFGetTypeID(posVal) == AXValueGetTypeID(),
        CFGetTypeID(sizeVal) == AXValueGetTypeID() else {
    return nil
  }
  var pt = CGPoint.zero
  var sz = CGSize.zero
  AXValueGetValue(posVal as! AXValue, .cgPoint, &pt)
  AXValueGetValue(sizeVal as! AXValue, .cgSize, &sz)
  if sz.width <= 1 || sz.height <= 1 { return nil }
  return ["x": Double(pt.x), "y": Double(pt.y), "width": Double(sz.width), "height": Double(sz.height)]
}

let interactiveRoles: Set<String> = [
  "AXButton", "AXTextField", "AXTextArea", "AXSecureTextField", "AXCheckBox", "AXRadioButton",
  "AXPopUpButton", "AXComboBox", "AXMenuItem", "AXMenuButton", "AXLink", "AXTab", "AXTabGroup",
  "AXSlider", "AXDisclosureTriangle", "AXIncrementor", "AXStaticText", "AXRow", "AXCell"
]

func walkAX(_ root: AXUIElement, maxCount: Int) -> [[String: Any]] {
  var results: [[String: Any]] = []
  var queue: [(AXUIElement, Int)] = [(root, 0)]
  var visited = 0
  let maxVisited = 1500
  var nextId = 1

  while !queue.isEmpty && results.count < maxCount && visited < maxVisited {
    let (el, depth) = queue.removeFirst()
    visited += 1
    let role = axString(el, kAXRoleAttribute as String)
    if interactiveRoles.contains(role), let b = axBounds(el) {
      let title = axString(el, kAXTitleAttribute as String)
      let desc = axString(el, kAXDescriptionAttribute as String)
      let secure = (role == "AXSecureTextField")
      let value = secure ? "" : String(axString(el, kAXValueAttribute as String).prefix(120))
      let enabled = axBool(el, kAXEnabledAttribute as String, defaultVal: true)
      if !title.isEmpty || !desc.isEmpty || !value.isEmpty || role == "AXTextField" || role == "AXTextArea" || secure {
        var item: [String: Any] = [
          "id": nextId,
          "role": role,
          "title": String(title.prefix(120)),
          "enabled": enabled,
          "secure": secure,
          "bounds": b
        ]
        if !desc.isEmpty { item["description"] = String(desc.prefix(120)) }
        if !value.isEmpty { item["value"] = value }
        results.append(item)
        nextId += 1
      }
    }
    if depth < 12 {
      var childrenRef: CFTypeRef?
      if AXUIElementCopyAttributeValue(el, kAXChildrenAttribute as CFString, &childrenRef) == .success,
         let children = childrenRef as? [AXUIElement] {
        for child in children.prefix(80) {
          queue.append((child, depth + 1))
        }
      }
    }
  }
  return results
}

func focusedIsSecure() -> Bool {
  let sys = AXUIElementCreateSystemWide()
  var focusedRef: CFTypeRef?
  guard AXUIElementCopyAttributeValue(sys, kAXFocusedUIElementAttribute as CFString, &focusedRef) == .success,
        let focused = focusedRef,
        CFGetTypeID(focused) == AXUIElementGetTypeID() else {
    return false
  }
  let el = focused as! AXUIElement
  let role = axString(el, kAXRoleAttribute as String)
  return role == "AXSecureTextField"
}

func keyCode(for key: String) -> CGKeyCode? {
  let table: [String: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
    "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19,
    "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27, "8": 28,
    "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35, "enter": 36, "return": 36,
    "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45,
    "m": 46, ".": 47, "tab": 48, "space": 49, "\u{60}": 50, "backspace": 51, "delete": 51,
    "escape": 53, "esc": 53, "left": 123, "right": 124, "down": 125, "up": 126,
    "home": 115, "end": 119, "pageup": 116, "pagedown": 121,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100
  ]
  return table[key]
}

func postKey(_ code: CGKeyCode, flags: CGEventFlags = []) {
  guard let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true),
        let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false) else { return }
  down.flags = flags
  up.flags = flags
  down.post(tap: .cghidEventTap)
  usleep(12_000)
  up.post(tap: .cghidEventTap)
}

let inputData = FileHandle.standardInput.readDataToEndOfFile()
guard let cmd = try? JSONDecoder().decode(Cmd.self, from: inputData) else {
  emit(["ok": false, "error": "invalid command JSON"])
  exit(1)
}

switch cmd.op {
case "probe":
  emit([
    "ok": true,
    "accessibility": AXIsProcessTrusted(),
    "screenRecording": CGPreflightScreenCaptureAccess()
  ])

case "list_windows":
  let frontPid = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? -1
  var bundleByPid: [Int32: String] = [:]
  for app in NSWorkspace.shared.runningApplications {
    if let b = app.bundleIdentifier { bundleByPid[app.processIdentifier] = b }
  }
  let opts: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
  let rawList = (CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]]) ?? []
  var out: [[String: Any]] = []
  for w in rawList {
    let layer = (w[kCGWindowLayer as String] as? Int) ?? -1
    if layer != 0 { continue }
    guard let id = w[kCGWindowNumber as String] as? Int,
          let pid = w[kCGWindowOwnerPID as String] as? Int32,
          let owner = w[kCGWindowOwnerName as String] as? String,
          let b = w[kCGWindowBounds as String] as? [String: Any],
          let x = b["X"] as? Double, let y = b["Y"] as? Double,
          let width = b["Width"] as? Double, let height = b["Height"] as? Double else { continue }
    if width < 80 || height < 60 { continue }
    let title = (w[kCGWindowName as String] as? String) ?? ""
    var row: [String: Any] = [
      "id": id,
      "pid": Int(pid),
      "appName": owner,
      "title": title,
      "bounds": ["x": x, "y": y, "width": width, "height": height],
      "frontmost": pid == frontPid
    ]
    if let bundle = bundleByPid[pid] { row["bundleId"] = bundle }
    out.append(row)
  }
  emit(["ok": true, "windows": out])

case "inspect":
  guard let pid = cmd.pid else {
    emit(["ok": false, "error": "pid required"])
    exit(1)
  }
  if !AXIsProcessTrusted() {
    emit(["ok": true, "elements": []])
    exit(0)
  }
  let appEl = AXUIElementCreateApplication(pid)
  // Wake Chromium/Electron Accessibility trees (Chrome, Dia, VS Code, Figma, Slack).
  AXUIElementSetAttributeValue(appEl, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
  var targetWin: AXUIElement?
  var winsRef: CFTypeRef?
  if AXUIElementCopyAttributeValue(appEl, kAXWindowsAttribute as CFString, &winsRef) == .success,
     let wins = winsRef as? [AXUIElement], !wins.isEmpty {
    targetWin = wins[0]
  }
  let root = targetWin ?? appEl
  let elements = walkAX(root, maxCount: min(max(cmd.maxElements ?? 60, 1), 120))
  emit(["ok": true, "elements": elements])

case "focus":
  guard let pid = cmd.pid else {
    emit(["ok": false, "error": "pid required"])
    exit(1)
  }
  if let app = NSRunningApplication(processIdentifier: pid) {
    app.activate(options: [])
    usleep(80_000)
    emit(["ok": true])
  } else {
    emit(["ok": false, "error": "application not found"])
  }

case "click":
  guard let x = cmd.x, let y = cmd.y else {
    emit(["ok": false, "error": "x and y required"])
    exit(1)
  }
  let pt = CGPoint(x: x, y: y)
  let isRight = cmd.button == "right"
  let downType: CGEventType = isRight ? .rightMouseDown : .leftMouseDown
  let upType: CGEventType = isRight ? .rightMouseUp : .leftMouseUp
  let btn: CGMouseButton = isRight ? .right : .left
  let clicks = (cmd.doubleClick == true && !isRight) ? 2 : 1
  if let move = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: pt, mouseButton: btn) {
    move.post(tap: .cghidEventTap)
    usleep(15_000)
  }
  for i in 1...clicks {
    guard let down = CGEvent(mouseEventSource: nil, mouseType: downType, mouseCursorPosition: pt, mouseButton: btn),
          let up = CGEvent(mouseEventSource: nil, mouseType: upType, mouseCursorPosition: pt, mouseButton: btn) else {
      emit(["ok": false, "error": "could not create mouse event"])
      exit(1)
    }
    down.setIntegerValueField(.mouseEventClickState, value: Int64(i))
    up.setIntegerValueField(.mouseEventClickState, value: Int64(i))
    down.post(tap: .cghidEventTap)
    usleep(18_000)
    up.post(tap: .cghidEventTap)
    if i < clicks { usleep(35_000) }
  }
  emit(["ok": true])

case "type":
  guard let text = cmd.text else {
    emit(["ok": false, "error": "text required"])
    exit(1)
  }
  if focusedIsSecure() {
    emit(["ok": false, "error": "Refused: focused field is a password/secure input."])
    exit(0)
  }
  let utf16 = Array(text.utf16)
  var idx = 0
  while idx < utf16.count {
    let end = min(idx + 16, utf16.count)
    var chunk = Array(utf16[idx..<end])
    if let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true),
       let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false) {
      down.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: &chunk)
      up.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: &chunk)
      down.post(tap: .cghidEventTap)
      usleep(10_000)
      up.post(tap: .cghidEventTap)
      usleep(10_000)
    }
    idx = end
  }
  if cmd.submit == true {
    usleep(20_000)
    postKey(36)
  }
  emit(["ok": true])

case "hotkey":
  guard let raw = cmd.keys else {
    emit(["ok": false, "error": "keys required"])
    exit(1)
  }
  let parts = raw.lowercased().split(separator: "+").map(String.init)
  guard let last = parts.last, let code = keyCode(for: last) else {
    emit(["ok": false, "error": "unsupported key"])
    exit(1)
  }
  var flags: CGEventFlags = []
  for mod in parts.dropLast() {
    switch mod {
    case "cmd", "command", "meta", "super": flags.insert(.maskCommand)
    case "ctrl", "control": flags.insert(.maskControl)
    case "alt", "option": flags.insert(.maskAlternate)
    case "shift": flags.insert(.maskShift)
    default: break
    }
  }
  postKey(code, flags: flags)
  emit(["ok": true])

case "scroll":
  let pt = CGPoint(x: cmd.x ?? 0, y: cmd.y ?? 0)
  let dy = cmd.deltaY ?? 0
  if cmd.x != nil && cmd.y != nil,
     let move = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: pt, mouseButton: .left) {
    move.post(tap: .cghidEventTap)
    usleep(12_000)
  }
  if let ev = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: dy, wheel2: 0, wheel3: 0) {
    ev.post(tap: .cghidEventTap)
  }
  emit(["ok": true])

default:
  emit(["ok": false, "error": "unknown op"])
  exit(1)
}
`;

const HELPER_HASH = createHash('sha256').update(MAC_HELPER_SWIFT).digest('hex').slice(0, 12);

/** Extract image pixel dimensions from a JPEG or PNG buffer without external dependencies. */
export function sniffImageDimensions(buf: Buffer): { width: number; height: number } | undefined {
  // PNG: 8-byte signature + IHDR chunk (width at 16..19, height at 20..23)
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  // JPEG: scan SOF0/SOF1/SOF2 markers (0xFF 0xC0..0xC2)
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) break;
      const marker = buf[i + 1]!;
      if (marker === 0xd9 || marker === 0xda) break;
      const len = buf.readUInt16BE(i + 2);
      if (len < 2) break;
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
  }
  return undefined;
}

class UnsupportedHostDriver implements HostOsDriver {
  readonly supported = false;
  readonly unsupportedReason: string;
  constructor(readonly platform: NodeJS.Platform) {
    this.unsupportedReason =
      platform === 'win32'
        ? 'Native Windows UIA/SendInput helper is not bundled in this experimental build yet (macOS is supported now).'
        : `Native host desktop control is currently available on macOS (detected platform: ${platform}).`;
  }
  async probe(): Promise<HostDriverPermissions> {
    return { accessibility: false, screenRecording: false, guiSession: false, helperReady: false };
  }
  async listWindows(): Promise<HostCopilotWindow[]> {
    return [];
  }
  async inspectWindow(): Promise<HostCopilotElement[]> {
    return [];
  }
  async captureWindow(): Promise<HostWindowCapture | undefined> {
    return undefined;
  }
  async focusApp(): Promise<void> {
    throw new Error(this.unsupportedReason);
  }
  async click(): Promise<void> {
    throw new Error(this.unsupportedReason);
  }
  async typeText(): Promise<void> {
    throw new Error(this.unsupportedReason);
  }
  async pressHotkey(): Promise<void> {
    throw new Error(this.unsupportedReason);
  }
  async scroll(): Promise<void> {
    throw new Error(this.unsupportedReason);
  }
}

class MacHostDriver implements HostOsDriver {
  readonly platform: NodeJS.Platform = 'darwin';
  readonly supported = true;
  private compiling?: Promise<string>;
  private readonly dir: string;
  private readonly binPath: string;
  private readonly srcPath: string;

  constructor(dataDir: string) {
    this.dir = join(dataDir, 'host-copilot');
    this.binPath = join(this.dir, `mac-helper-${HELPER_HASH}`);
    this.srcPath = join(this.dir, `mac-helper-${HELPER_HASH}.swift`);
  }

  private async ensureHelper(): Promise<string> {
    if (existsSync(this.binPath)) return this.binPath;
    if (this.compiling) return this.compiling;
    this.compiling = (async () => {
      const swiftc = findOnPath('swiftc', process.env, process.platform);
      if (!swiftc) {
        throw new Error('macOS Command Line Tools (swiftc) are required for native Host Desktop Co-pilot.');
      }
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      writeFileSync(this.srcPath, MAC_HELPER_SWIFT, { mode: 0o600 });
      const tmpBin = `${this.binPath}.${randomBytes(4).toString('hex')}`;
      const r = await runProcess({
        bin: swiftc,
        args: ['-O', this.srcPath, '-o', tmpBin],
        env: process.env,
        timeoutMs: 45_000,
        maxCapture: 64 * 1024,
        maxStderrCapture: 64 * 1024,
      });
      if (r.code !== 0 || !existsSync(tmpBin)) {
        try {
          unlinkSync(tmpBin);
        } catch {
          /* ignore */
        }
        throw new Error(`Failed to compile macOS Host Co-pilot helper: ${(r.stderr || r.stdout).trim().slice(0, 300)}`);
      }
      const { renameSync } = await import('node:fs');
      renameSync(tmpBin, this.binPath);
      return this.binPath;
    })();
    try {
      return await this.compiling;
    } finally {
      this.compiling = undefined;
    }
  }

  private async call<T extends Record<string, unknown>>(payload: Record<string, unknown>, timeoutMs = 8_000): Promise<T> {
    const bin = await this.ensureHelper();
    const r = await runProcess({
      bin,
      args: [],
      env: process.env,
      stdin: JSON.stringify(payload),
      timeoutMs,
      maxCapture: 2 * 1024 * 1024,
      maxStderrCapture: 32 * 1024,
    });
    if (r.timedOut) throw new Error('Host desktop helper timed out.');
    const raw = r.stdout.trim();
    if (!raw) throw new Error(r.stderr.trim() || `Host desktop helper exited with code ${r.code ?? 'unknown'}`);
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      throw new Error(`Host desktop helper returned non-JSON output: ${raw.slice(0, 200)}`);
    }
    if (parsed.ok === false) {
      throw new Error(typeof parsed.error === 'string' ? parsed.error : 'Host desktop action failed');
    }
    return parsed as T;
  }

  async probe(): Promise<HostDriverPermissions> {
    const guiSession = macGuiSession();
    if (!guiSession) {
      return { accessibility: false, screenRecording: false, guiSession: false, helperReady: false };
    }
    try {
      const res = await this.call<{ accessibility?: boolean; screenRecording?: boolean }>({ op: 'probe' }, 45_000);
      return {
        accessibility: Boolean(res.accessibility),
        screenRecording: Boolean(res.screenRecording),
        guiSession: true,
        helperReady: true,
      };
    } catch {
      return { accessibility: false, screenRecording: false, guiSession: true, helperReady: false };
    }
  }

  async listWindows(): Promise<HostCopilotWindow[]> {
    const res = await this.call<{ windows?: HostCopilotWindow[] }>({ op: 'list_windows' });
    const raw = Array.isArray(res.windows) ? res.windows : [];
    return raw.map((w) => {
      const denyReason = hostAppDenyReason(w.appName, w.bundleId);
      return {
        ...w,
        ...(denyReason ? { denied: true, denyReason } : {}),
      };
    });
  }

  async inspectWindow(pid: number, windowId: number, maxElements = 60): Promise<HostCopilotElement[]> {
    const res = await this.call<{ elements?: HostCopilotElement[] }>({
      op: 'inspect',
      pid,
      windowId,
      maxElements,
    });
    return Array.isArray(res.elements) ? res.elements : [];
  }

  async captureWindow(windowId: number, bounds: HostCopilotBounds): Promise<HostWindowCapture | undefined> {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const tmp = join(this.dir, `shot-${randomBytes(6).toString('hex')}.jpg`);
    try {
      // Strictly capture the single authorized window ID without drop shadow or shutter sound.
      let r = await runProcess({
        bin: '/usr/sbin/screencapture',
        args: ['-x', '-o', '-l', String(windowId), '-t', 'jpg', tmp],
        env: process.env,
        timeoutMs: 6_000,
        maxCapture: 8 * 1024,
        maxStderrCapture: 8 * 1024,
      });
      if (r.code !== 0 || !existsSync(tmp)) {
        // Fallback to exact window rect if window-id capture fails on a particular surface.
        const rect = `${Math.round(bounds.x)},${Math.round(bounds.y)},${Math.round(bounds.width)},${Math.round(bounds.height)}`;
        r = await runProcess({
          bin: '/usr/sbin/screencapture',
          args: ['-x', '-R', rect, '-t', 'jpg', tmp],
          env: process.env,
          timeoutMs: 6_000,
          maxCapture: 8 * 1024,
          maxStderrCapture: 8 * 1024,
        });
      }
      if (r.code !== 0 || !existsSync(tmp)) return undefined;
      const buf = readFileSync(tmp);
      if (buf.length === 0) return undefined;
      const dims = sniffImageDimensions(buf) ?? { width: Math.round(bounds.width), height: Math.round(bounds.height) };
      return {
        dataUrl: `data:image/jpeg;base64,${buf.toString('base64')}`,
        mimeType: 'image/jpeg',
        width: dims.width,
        height: dims.height,
      };
    } finally {
      try {
        unlinkSync(tmp);
      } catch {
        /* ignore */
      }
    }
  }

  async focusApp(pid: number): Promise<void> {
    await this.call({ op: 'focus', pid });
  }

  async click(x: number, y: number, opts?: { button?: 'left' | 'right'; double?: boolean }): Promise<void> {
    await this.call({
      op: 'click',
      x,
      y,
      button: opts?.button ?? 'left',
      doubleClick: Boolean(opts?.double),
    });
  }

  async typeText(text: string, opts?: { submit?: boolean }): Promise<void> {
    await this.call({ op: 'type', text, submit: Boolean(opts?.submit) });
  }

  async pressHotkey(keys: string): Promise<void> {
    await this.call({ op: 'hotkey', keys });
  }

  async scroll(x: number, y: number, deltaY: number): Promise<void> {
    await this.call({ op: 'scroll', x, y, deltaY });
  }
}

/** Create the appropriate Host OS driver for the current platform. */
export function createHostOsDriver(dataDir: string, platform: NodeJS.Platform = process.platform): HostOsDriver {
  if (platform === 'darwin') return new MacHostDriver(dataDir);
  return new UnsupportedHostDriver(platform);
}
