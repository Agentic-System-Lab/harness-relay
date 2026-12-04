/**
 * What the chat's window gets for `getDisplayMedia` (`session.setDisplayMediaRequestHandler`): on macOS 15
 * and later the system's own picker, and elsewhere (Windows, Linux, and macOS < 15) a screen & window
 * picker modal of the app's own.
 *
 * Pure helpers (`toPickerSources`, `parsePickerTitle`, `renderPickerHtml`, `buildPickerInitScript`)
 * and lightweight structural window interfaces avoid importing `electron` directly so root
 * typecheck and unit tests run without `desktop/node_modules` installed.
 */

export const PICK_TITLE_PREFIX = '__relay_pick__:';
export const CANCEL_TITLE = '__relay_cancel__';

/**
 * Whether macOS has ScreenCaptureKit's own picker (`SCContentSharingPicker`) for Electron to open: macOS
 * 15 and later, as Electron's `isDisplayMediaSystemPickerAvailable()` decides (`systemVersion` from
 * `process.getSystemVersion()`).
 */
export function macSystemPickerAvailable(platform: string, systemVersion: string): boolean {
  if (platform !== 'darwin') return false;
  const major = Number.parseInt(systemVersion, 10);
  return Number.isFinite(major) && major >= 15;
}

/** The id of the video source that opens the system's picker (`content::DesktopMediaID`'s window -4). */
const MAC_SYSTEM_PICKER_ID = -4;
let systemPickerSession = -1;

/**
 * A video source for the handler's answer that has Electron open macOS's own picker, the same one its
 * `useSystemPicker` option answers with (lib/browser/api/session.ts, `systemPickerVideoSource`): each
 * answer a new id. The option itself is not used: with it, Electron answers every request with this
 * video alone, never audio, so a meeting's system audio would never arrive (Electron 45).
 */
export function macSystemPickerSource(): { id: string; name: string } {
  return { id: `window:${MAC_SYSTEM_PICKER_ID}:${systemPickerSession--}`, name: '' };
}

/**
 * The streams a `getDisplayMedia` request is answered with: the video chosen, and the system's audio
 * (`'loopback'`: Core Audio taps on macOS 14.2 and later, WASAPI on Windows) when it may and the page
 * asked for audio.
 */
export function displayStreams<V>(video: V, withAudio: boolean): { video: V; audio?: 'loopback' } {
  return withAudio ? { video, audio: 'loopback' } : { video };
}

/**
 * The source to capture without the app's picker: on Linux, the one `desktopCapturer.getSources()`
 * gave when it gave one, which under Wayland is what the user chose in the system's own dialog (the
 * desktop portal's, which `getSources()` opens there); asking again in a picker of one would only
 * repeat it. Elsewhere none: the app's picker lists the screens and windows to choose from.
 */
export function chosenWithoutPicker<S>(platform: string, sources: readonly S[]): S | undefined {
  return platform === 'linux' && sources.length === 1 ? sources[0] : undefined;
}

export interface DisplayPickerSource {
  id: string;
  name: string;
  kind: 'screen' | 'window';
  thumbnail: string;
  icon?: string;
}

export interface DisplayPickerLabels {
  title: string;
  screens: string;
  windows: string;
  share: string;
  cancel: string;
  empty: string;
  audioNote?: string;
}

export interface RawDesktopSource {
  id: string;
  name: string;
  thumbnail: { isEmpty(): boolean; toDataURL(): string; toJPEG?: (quality: number) => Buffer };
  appIcon?: { isEmpty(): boolean; toDataURL(): string } | null;
}

/** Filters and normalizes `desktopCapturer.getSources` results for the picker UI. */
export function toPickerSources(raw: readonly RawDesktopSource[], excludeTitle?: string): DisplayPickerSource[] {
  const out: DisplayPickerSource[] = [];
  for (const s of raw) {
    const kind: 'screen' | 'window' = s.id.startsWith('screen:') ? 'screen' : 'window';
    const name = s.name.trim();
    if (kind === 'window' && (!name || (excludeTitle && name === excludeTitle))) continue;
    let thumbnail = '';
    if (!s.thumbnail.isEmpty()) {
      thumbnail = s.thumbnail.toJPEG ? `data:image/jpeg;base64,${s.thumbnail.toJPEG(75).toString('base64')}` : s.thumbnail.toDataURL();
    }
    const icon = s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : undefined;
    out.push({ id: s.id, name: name || s.id, kind, thumbnail, ...(icon ? { icon } : {}) });
  }
  return out;
}

/** Parses a picker signal encoded in `document.title` (`page-title-updated`). */
export function parsePickerTitle(title: string): { kind: 'pick'; id: string } | { kind: 'cancel' } | null {
  if (title === CANCEL_TITLE) return { kind: 'cancel' };
  if (title.startsWith(PICK_TITLE_PREFIX)) {
    const id = title.slice(PICK_TITLE_PREFIX.length);
    return id ? { kind: 'pick', id } : { kind: 'cancel' };
  }
  return null;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
}

function safeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/** Builds the `executeJavaScript` call that populates the picker after `did-finish-load` (avoids Chromium's 2 MB URL limit). */
export function buildPickerInitScript(o: { sources: readonly DisplayPickerSource[]; labels: DisplayPickerLabels }): string {
  const payload = safeJson({
    sources: o.sources,
    labels: o.labels,
    pickPrefix: PICK_TITLE_PREFIX,
    cancelTitle: CANCEL_TITLE,
  });
  return `window.__relayInit(${payload});`;
}

/** The app's colours (src/web/styles.css), for the picker's page and its window's background. */
export function pickerColors(dark: boolean) {
  return dark
    ? {
        bg: '#212121',
        surface: '#2b2b2d',
        border: '#3a3a3d',
        text: '#ececec',
        muted: '#a1a1aa',
        primary: '#ececec',
        primaryText: '#18181b',
      }
    : {
        bg: '#ffffff',
        surface: '#f4f4f5',
        border: '#e4e4e7',
        text: '#18181b',
        muted: '#71717a',
        primary: '#18181b',
        primaryText: '#ffffff',
      };
}

/**
 * Renders the self-contained HTML shell shown inside the modal picker BrowserWindow.
 * Thumbnails and source lists are injected after load via `buildPickerInitScript` so the `data:` URL
 * always stays a few kilobytes regardless of how many windows are open.
 */
export function renderPickerHtml(o: { labels: DisplayPickerLabels; dark: boolean; lang?: string }): string {
  const { labels, dark } = o;
  // The app's own tokens (src/web/styles.css, design/design-language.md §2–3), light and dark.
  const c = pickerColors(dark);

  return `<!doctype html>
<html lang="${escapeHtml(o.lang ?? 'en')}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
<title>${escapeHtml(labels.title)}</title>
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; height: 100%; background: ${c.bg}; color: ${c.text}; font: 14px/22px ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif; user-select: none; }
  body { display: flex; flex-direction: column; }
  header { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; padding: 16px 24px 12px; border-bottom: 1px solid ${c.border}; }
  .heading { min-width: 0; }
  h1 { margin: 0; font-size: 18px; line-height: 28px; font-weight: 600; }
  .note { margin: 0; color: ${c.muted}; }
  .tabs { display: flex; gap: 4px; padding: 4px; border-radius: 12px; background: ${c.surface}; }
  .tab { min-height: 30px; border: none; background: transparent; color: ${c.muted}; border-radius: 8px; padding: 0 12px; font: inherit; white-space: nowrap; cursor: pointer; display: inline-flex; align-items: center; }
  .tab.active { background: ${c.bg}; color: ${c.text}; font-weight: 600; box-shadow: 0 1px 3px rgb(0 0 0 / 0.12); }
  .tab:disabled { opacity: 0.4; cursor: default; }
  main { flex: 1; overflow: auto; padding: 16px 24px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 12px; }
  .card { display: flex; flex-direction: column; gap: 8px; padding: 8px; border-radius: 14px; border: 1px solid ${c.border}; background: ${c.bg}; cursor: pointer; text-align: left; color: inherit; font: inherit; }
  .card:hover { background: ${c.surface}; }
  .card.selected { border-color: ${c.text}; box-shadow: inset 0 0 0 1px ${c.text}; }
  .thumb { width: 100%; aspect-ratio: 16 / 9; background: #000; border-radius: 8px; overflow: hidden; display: flex; align-items: center; justify-content: center; }
  .thumb img { width: 100%; height: 100%; object-fit: contain; display: block; }
  .meta { display: flex; align-items: center; gap: 8px; min-width: 0; padding: 0 4px; }
  .icon { width: 16px; height: 16px; flex: 0 0 16px; object-fit: contain; }
  .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; line-height: 20px; }
  .empty { text-align: center; color: ${c.muted}; padding: 48px 16px; }
  footer { display: flex; align-items: center; gap: 8px; padding: 12px 24px 20px; border-top: 1px solid ${c.border}; }
  button.btn { min-height: 38px; border-radius: 999px; padding: 0 18px; font: inherit; white-space: nowrap; cursor: pointer; display: inline-flex; align-items: center; border: 1px solid ${c.border}; background: transparent; color: ${c.text}; }
  button.btn:hover:not(:disabled) { background: ${c.surface}; }
  button.btn.primary { margin-left: auto; border-color: ${c.primary}; background: ${c.primary}; color: ${c.primaryText}; font-weight: 600; }
  button.btn:disabled { opacity: 0.4; cursor: default; }
  button:focus-visible { outline: 2px solid #2563eb; outline-offset: 2px; }
  @media (pointer: coarse) {
    .tab { min-height: 44px; }
    button.btn { min-height: 44px; }
  }
</style>
</head>
<body>
  <header>
    <div class="heading">
      <h1>${escapeHtml(labels.title)}</h1>
      ${labels.audioNote ? `<p class="note">${escapeHtml(labels.audioNote)}</p>` : ''}
    </div>
    <div class="tabs" role="tablist">
      <button type="button" class="tab" id="tab-screen" role="tab"></button>
      <button type="button" class="tab" id="tab-window" role="tab"></button>
    </div>
  </header>
  <main id="content"></main>
  <footer>
    <button type="button" class="btn" id="btn-cancel">${escapeHtml(labels.cancel)}</button>
    <button type="button" class="btn primary" id="btn-share">${escapeHtml(labels.share)}</button>
  </footer>
<script>
window.__relayInit = function (cfg) {
  var screens = cfg.sources.filter(function (s) { return s.kind === 'screen'; });
  var windows = cfg.sources.filter(function (s) { return s.kind === 'window'; });
  var activeTab = screens.length ? 'screen' : 'window';
  var selectedId = (activeTab === 'screen' ? screens[0] : windows[0]);
  selectedId = selectedId ? selectedId.id : '';

  var tabScreen = document.getElementById('tab-screen');
  var tabWindow = document.getElementById('tab-window');
  var content = document.getElementById('content');
  var btnCancel = document.getElementById('btn-cancel');
  var btnShare = document.getElementById('btn-share');

  tabScreen.textContent = cfg.labels.screens + ' (' + screens.length + ')';
  tabWindow.textContent = cfg.labels.windows + ' (' + windows.length + ')';
  tabScreen.disabled = screens.length === 0;
  tabWindow.disabled = windows.length === 0;

  function confirmPick() {
    if (!selectedId) return;
    document.title = cfg.pickPrefix + selectedId;
  }
  function cancelPick() {
    document.title = cfg.cancelTitle;
  }

  function render() {
    tabScreen.className = 'tab' + (activeTab === 'screen' ? ' active' : '');
    tabWindow.className = 'tab' + (activeTab === 'window' ? ' active' : '');
    tabScreen.setAttribute('aria-selected', activeTab === 'screen' ? 'true' : 'false');
    tabWindow.setAttribute('aria-selected', activeTab === 'window' ? 'true' : 'false');
    var list = activeTab === 'screen' ? screens : windows;
    if (list.length && !list.some(function (s) { return s.id === selectedId; })) {
      selectedId = list[0].id;
    }
    btnShare.disabled = !selectedId;
    content.innerHTML = '';
    if (!list.length) {
      var empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = cfg.labels.empty;
      content.appendChild(empty);
      return;
    }
    var grid = document.createElement('div');
    grid.className = 'grid';
    list.forEach(function (src) {
      var card = document.createElement('button');
      card.type = 'button';
      card.className = 'card' + (src.id === selectedId ? ' selected' : '');
      card.setAttribute('aria-pressed', src.id === selectedId ? 'true' : 'false');
      var thumb = document.createElement('div');
      thumb.className = 'thumb';
      if (src.thumbnail) {
        var img = document.createElement('img');
        img.src = src.thumbnail;
        img.alt = '';
        thumb.appendChild(img);
      }
      card.appendChild(thumb);
      var meta = document.createElement('div');
      meta.className = 'meta';
      if (src.icon) {
        var ic = document.createElement('img');
        ic.className = 'icon';
        ic.src = src.icon;
        ic.alt = '';
        meta.appendChild(ic);
      }
      var name = document.createElement('span');
      name.className = 'name';
      name.textContent = src.name;
      name.title = src.name;
      meta.appendChild(name);
      card.appendChild(meta);
      card.addEventListener('click', function () {
        selectedId = src.id;
        render();
      });
      card.addEventListener('dblclick', function () {
        selectedId = src.id;
        confirmPick();
      });
      grid.appendChild(card);
    });
    content.appendChild(grid);
  }

  tabScreen.addEventListener('click', function () { activeTab = 'screen'; render(); });
  tabWindow.addEventListener('click', function () { activeTab = 'window'; render(); });
  btnCancel.addEventListener('click', cancelPick);
  btnShare.addEventListener('click', confirmPick);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { e.preventDefault(); cancelPick(); }
    else if (e.key === 'Enter' && selectedId && !(e.target instanceof HTMLButtonElement)) {
      e.preventDefault();
      confirmPick();
    }
  });
  render();
};
</script>
</body>
</html>`;
}

export interface PickerWebContentsLike {
  setWindowOpenHandler(handler: () => { action: 'deny' }): void;
  on(event: 'will-navigate' | 'will-redirect', listener: (event: { preventDefault(): void }) => void): unknown;
  on(event: 'did-finish-load' | 'render-process-gone', listener: () => void): unknown;
  executeJavaScript(code: string): Promise<unknown>;
}

export interface PickerWindowLike {
  readonly webContents: PickerWebContentsLike;
  setMenuBarVisibility(visible: boolean): void;
  show(): void;
  focus(): void;
  isDestroyed(): boolean;
  close(): void;
  loadURL(url: string): Promise<unknown>;
  once(event: 'ready-to-show', listener: () => void): unknown;
  on(event: 'page-title-updated', listener: (event: { preventDefault(): void }, title: string) => void): unknown;
  on(event: 'closed', listener: () => void): unknown;
}

export type PickerWindowConstructor = new (options: Record<string, unknown>) => PickerWindowLike;

/**
 * Opens a modal screen/window picker window and resolves with the chosen source,
 * or `null` if cancelled or no sources are available.
 */
export function pickDisplaySource<S extends RawDesktopSource>(o: {
  BrowserWindow: PickerWindowConstructor;
  parent?: { isDestroyed(): boolean };
  sources: readonly S[];
  labels: DisplayPickerLabels;
  dark: boolean;
  /** The language the labels are in, for the page's `lang` (CJK fonts and line breaking). */
  lang?: string;
  icon?: string;
}): Promise<S | null> {
  const items = toPickerSources(o.sources, o.labels.title);
  if (!items.length) return Promise.resolve(null);
  const byId = new Map(o.sources.map((s) => [s.id, s]));
  const parent = o.parent && !o.parent.isDestroyed() ? o.parent : undefined;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (choice: S | null) => {
      if (settled) return;
      settled = true;
      resolve(choice);
    };

    const picker = new o.BrowserWindow({
      title: o.labels.title,
      width: 720,
      height: 540,
      minWidth: 480,
      minHeight: 360,
      parent,
      modal: Boolean(parent),
      show: false,
      minimizable: false,
      maximizable: false,
      autoHideMenuBar: true,
      backgroundColor: pickerColors(o.dark).bg,
      ...(o.icon ? { icon: o.icon } : {}),
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    picker.setMenuBarVisibility(false);
    picker.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    picker.webContents.on('will-navigate', (event) => event.preventDefault());
    picker.webContents.on('will-redirect', (event) => event.preventDefault());
    const reveal = () => {
      if (picker.isDestroyed()) return;
      picker.show();
      picker.focus();
    };
    picker.once('ready-to-show', reveal);
    const fail = () => {
      finish(null);
      if (!picker.isDestroyed()) picker.close();
    };
    // Each time the page loads (a reload, from the View menu or a key, gives an empty page again).
    picker.webContents.on('did-finish-load', () => {
      if (picker.isDestroyed()) return;
      void picker.webContents
        .executeJavaScript(buildPickerInitScript({ sources: items, labels: o.labels }))
        .then(reveal)
        .catch(fail);
    });
    // A page that crashed shows nothing to pick from.
    picker.webContents.on('render-process-gone', fail);
    picker.on('page-title-updated', (event, title) => {
      const parsed = parsePickerTitle(title);
      if (!parsed) return;
      event.preventDefault();
      finish(parsed.kind === 'pick' ? (byId.get(parsed.id) ?? null) : null);
      if (!picker.isDestroyed()) picker.close();
    });
    picker.on('closed', () => finish(null));

    const html = renderPickerHtml({ labels: o.labels, dark: o.dark, ...(o.lang ? { lang: o.lang } : {}) });
    void picker.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(fail);
  });
}
