import { localFilePath } from '../shared/media';
import {
  PREVIEW_RECIPES,
  TEAM_WORKTREE,
  inDependencies,
  isAppEntry,
  isFolderPreviewEntry,
  type AppPreviewRequest,
  type AppPreviewSession,
  type ChatMessage,
  type Conversation,
  type FileEntry,
  type FileRoot,
  type Permission,
  type PreviewStartEvent,
  type PreviewStartProgress,
  type PreviewStartStage,
  type PreviewTerminalEvent,
} from '../shared/types';
import { parseRegionSelection, type WidgetRegionSelection } from './widget';

/** The path was decoded by localFilePath (reply), or comes straight from a Files listing. */
export function filePreviewTarget(path: string): AppPreviewRequest | undefined {
  const clean = path.replace(/\\/g, '/');
  const slash = clean.lastIndexOf('/');
  const entry = clean.slice(slash + 1);
  const container = (PREVIEW_RECIPES as readonly string[]).includes(entry);
  if (entry !== 'package.json' && !container && !/\.html?$/i.test(entry)) return;
  const prefix = clean.slice(0, slash + 1);
  const folder = /^(?:[a-z]:)?\/$/i.test(prefix) ? prefix : prefix.slice(0, -1);
  return { mode: container ? 'container' : entry === 'package.json' ? 'build' : 'static', folder, entry };
}

/** Whether `AppPreview` accepts `relay-preview-select` postMessages (`bend/security.bend`: `preview_accepts_select_message`). */
export function previewAcceptsSelectMessage(hasChat: boolean, annotating: boolean): boolean {
  return hasChat && annotating;
}

/** Whether `AppPreview` renders the `.app-preview-problems` footer (`bend/security.bend`: `preview_shows_problems_bar`). */
export function previewShowsProblemsBar(hasChat: boolean, hasProblems: boolean, hasIssues: boolean): boolean {
  return hasProblems || (hasChat && hasIssues);
}

/** Whether `AppPreview` offers the Edit tab (`bend/security.bend`: `preview_shows_edit_tab`): never on a read-only project board. */
export function previewShowsEditTab(hasChat: boolean, hasFolder: boolean): boolean {
  return hasChat && hasFolder;
}

/** Whether a folder's direct entries include a regular, non-symlink file that makes the folder previewable (`FOLDER_PREVIEW_ENTRIES`). */
export function hasFolderPreviewEntry(entries: readonly Pick<FileEntry, 'name' | 'kind' | 'link'>[]): boolean {
  return entries.some((entry) => entry.kind === 'file' && !entry.link && isFolderPreviewEntry(entry.name));
}

/** Whether Files shows "Preview this folder" for the current folder (`bend/security.bend`: `preview_shows_folder_button`). */
export function previewShowsFolderButton(hasPreview: boolean, folderPreviewable: boolean): boolean {
  return hasPreview && folderPreviewable;
}

/** Complete SSE messages' data in what was read so far, and what is left for the next read. */
export function sseMessages(buffer: string): { messages: string[]; rest: string } {
  const parts = buffer.replace(/\r\n/g, '\n').split('\n\n');
  const rest = parts.pop() ?? '';
  const messages = parts.flatMap((part) => {
    const lines = part.split('\n');
    if (lines.some((line) => line.startsWith('event:') && line.slice(6).trim() !== 'message')) return [];
    const data = lines.filter((line) => line.startsWith('data:')).map((line) => line.slice(5).replace(/^ /, ''));
    return data.length ? [data.join('\n')] : [];
  });
  return { messages, rest };
}

/** A terminal stream's event, or nothing for anything else. */
export function terminalEvent(text: string): PreviewTerminalEvent | undefined {
  try {
    const event = JSON.parse(text) as PreviewTerminalEvent;
    if (event && ['output', 'phase', 'page', 'closed'].includes(event.type)) return event;
  } catch {
    /* not one */
  }
}

export function base64Bytes(data: string): Uint8Array {
  const text = atob(data);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}

/** What the panel shows of a container preview. */
export interface TerminalState {
  phase?: Extract<PreviewTerminalEvent, { type: 'phase' }>['phase'];
  code?: number;
  error?: string;
  command?: string;
  /** The app serves its page. */
  page: boolean;
  closed: boolean;
}

export const NO_TERMINAL: TerminalState = { page: false, closed: false };

export function nextTerminalState(state: TerminalState, event: PreviewTerminalEvent): TerminalState {
  switch (event.type) {
    case 'phase':
      return {
        ...state,
        phase: event.phase,
        code: event.code,
        error: event.error,
        // A new run says its command; the last one stays offered after it exits.
        command: event.command ?? (event.phase === 'exited' || event.phase === 'failed' ? state.command : undefined),
        page: event.phase === 'running' ? state.page : false,
      };
    case 'page':
      return { ...state, page: true };
    case 'closed':
      return { ...state, closed: true, page: false };
    default:
      return state;
  }
}

/** The text a terminal showed, without its escape sequences, as lines a message can quote. */
export function terminalText(raw: string): string {
  return (
    raw
      // OSC (titles, links) up to BEL or ST, then CSI and other ESC sequences.
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
      .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
      .replace(/\x1b[@-Z\\-_]/g, '')
      .replace(/\r+\n/g, '\n')
      // A carriage return alone redraws its line: what follows it is what stayed.
      .split('\n')
      .map((line) => line.split('\r').pop()!)
      .join('\n')
      .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
  );
}

/** The terminal's last lines, for a message to an agent. */
export function terminalTail(raw: string, lines = 40): string {
  return terminalText(raw).replace(/\n+$/, '').split('\n').slice(-lines).join('\n');
}

/** A panel selection also knows who handed over the file, and, for Files, its displayed absolute folder. */
export interface PreviewSelection {
  request: AppPreviewRequest;
  label: string;
  folder?: string;
  agentName?: string;
  /** Relay opened it by itself, when the team made an app: Docker's setup waits for a click. */
  auto?: boolean;
  /** False: the panel shows the target and waits for Start preview (see `startsByItself`). */
  autoStart?: boolean;
  /** The chat's permission when Relay opened it: what the panel finds is checked against it again. */
  permission?: Permission;
}

// --- The app the team made: what the panel opens by itself, the card and the header's button ---

/** The local files a reply's text links to, as the chat makes links of them: outside code. */
export function linkedFiles(text: string): string[] {
  const prose: string[] = [];
  let fence: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = undefined;
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    prose.push(line.replace(/(`+)[^`]*?\1/g, ''));
  }
  const body = prose.join('\n');
  const urls = [
    ...[...body.matchAll(/\]\(\s*<([^>\n]+)>/g)].map((m) => m[1]!),
    ...[...body.matchAll(/\]\(\s*([^\s)<][^\s)]*)/g)].map((m) => m[1]!),
    ...[...body.matchAll(/^ {0,3}\[[^\]\n]+\]:\s*<?([^\s>]+)>?/gm)].map((m) => m[1]!),
    ...[...body.matchAll(/<(file:[^>\s]+)>/gi)].map((m) => m[1]!),
  ];
  return urls.flatMap((url) => localFilePath(url) ?? []);
}

/** How well a file says how its folder runs: a compose file or Dockerfile, then npm, then an index page. */
function entryRank(entry: string): number {
  if ((PREVIEW_RECIPES as readonly string[]).includes(entry)) return 0;
  if (entry === 'package.json') return 1;
  return /^index\.html?$/i.test(entry) ? 2 : 3;
}

/** Of these files, the one a preview starts from: the shallowest folder, then its best entry. Never one in a dependency folder (node_modules, .venv…). */
export function bestPreviewPath(paths: readonly string[]): string | undefined {
  const candidates = paths
    .map((path) => path.replace(/\\/g, '/').replace(/^(\.\/)+/, ''))
    .filter((path) => filePreviewTarget(path) && !inDependencies(path.split('/')));
  const depth = (path: string) => path.split('/').length;
  const entry = (path: string) => path.slice(path.lastIndexOf('/') + 1);
  return candidates.sort((a, b) => depth(a) - depth(b) || entryRank(entry(a)) - entryRank(entry(b)))[0];
}

export interface PreviewSuggestion {
  /** The reply it comes from: its author's files (its own worktree in parallel mode). */
  messageId: string;
  agentName: string;
  /** Where the reply is in the conversation. */
  index: number;
  /** A file the reply links to, as written (see `filePreviewTarget`); none: the app is in the files its turn changed, which the server finds (`changedPreviewTarget`). */
  path?: string;
  /** Its turn added or changed files: only such a reply may open by itself (a link alone may not). */
  changed: boolean;
}

/** A file a turn added or changed that may say how an app runs, or be its page. */
function appFile(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1);
  // What runs an app or a page, or an app's entry in another language (app.py, main.go…).
  return (isAppEntry(name) || Boolean(filePreviewTarget(name))) && !inDependencies(path.split('/'));
}

/**
 * The app the team made last: the newest finished reply that links a page, a package.json, a
 * Dockerfile or a compose file (a link first, as its author pointed at it), or whose turn added or
 * changed one.
 */
export function previewSuggestion(messages: readonly ChatMessage[]): PreviewSuggestion | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const msg = messages[index]!;
    if (msg.author.kind !== 'agent' || msg.status !== 'done') continue;
    let read = replyApps.get(msg);
    if (!read) {
      read = replyApp(msg);
      replyApps.set(msg, read);
    }
    if (read.path || read.changedApp)
      return {
        messageId: msg.id,
        agentName: msg.agentName ?? '',
        index,
        ...(read.path !== undefined && { path: read.path }),
        changed: read.changed,
      };
  }
  return undefined;
}

/** Each finished reply read once: the conversation is a new object with every word streamed. */
const replyApps = new WeakMap<ChatMessage, { path?: string; changed: boolean; changedApp: boolean }>();

function replyApp(msg: ChatMessage): { path?: string; changed: boolean; changedApp: boolean } {
  const text = msg.parts.map((part) => (part.type === 'text' ? part.text : '')).join('\n');
  const files = (msg.changes ?? []).flatMap((c) => c.files.filter((f) => f.status !== 'D').map((f) => f.path.replace(/\\/g, '/')));
  return { path: bestPreviewPath(linkedFiles(text)), changed: files.length > 0, changedApp: files.some(appFile) };
}

/** The conversation's finished replies, by id. */
export function finishedReplies(messages: readonly ChatMessage[]): string[] {
  return messages.filter((m) => m.author.kind === 'agent' && m.status === 'done').map((m) => m.id);
}

/**
 * The finished replies the page has dealt with: those there when it opened, then those there when
 * a lookup of the team's app started, once it has finished. Only a reply not dealt with may open by
 * itself: never one there when the chat was opened, nor one a Retry or an edit falls back to.
 */
export class DealtReplies {
  private readonly ids: Set<string>;
  constructor(initial: Iterable<string>) {
    this.ids = new Set(initial);
  }
  fresh(id: string): boolean {
    return !this.ids.has(id);
  }
  dealt(ids: Iterable<string>): void {
    for (const id of ids) this.ids.add(id);
  }
}

/**
 * Whether the app a reply made opens by itself: only from a turn that changed files, only a reply
 * the page had not dealt with yet (never one there when it opened, nor one a Retry or an edit falls
 * back to), each folder once, never over another preview, nor on a phone or tablet, where it would
 * cover the chat, nor in a browser elsewhere, which may not reach the preview's hostname.
 */
export function opensByItself(
  app: { changed: boolean; fresh: boolean; folder: string },
  o: { opened: ReadonlySet<string>; panelOpen: boolean; narrow: boolean; local: boolean },
): boolean {
  return app.changed && app.fresh && !o.opened.has(app.folder) && !o.panelOpen && !o.narrow && o.local;
}

/** This page was opened on the computer running Relay (its own hostnames reach the previews). */
export function localPage(hostname: string): boolean {
  return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(hostname);
}

/** What the card shows of an app: its folder relative to the working directory it is in, and its entry. */
export function shownApp(folder: string, entry: string, cwds: readonly string[]): string {
  const clean = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '');
  const where = clean(folder);
  for (const cwd of cwds.map(clean)) {
    if (where === cwd) return entry;
    if (cwd && where.startsWith(cwd + '/')) return `${where.slice(cwd.length + 1)}/${entry}`;
  }
  return `${where}/${entry}`;
}

/**
 * Whether a preview Relay opened by itself also starts by itself. A static page and an npm project
 * run offline; a Dockerfile's or compose file's build can reach the network, so below full access it
 * waits for the user's click, as it did before Relay opened anything by itself.
 */
export function startsByItself(mode: AppPreviewRequest['mode'], permission: Permission): boolean {
  return mode !== 'container' || permission === 'full';
}

/** The steps a preview takes before its page shows (design §10.3): getting ready, building, starting. */
export const PREVIEW_STEPS = ['prepare', 'build', 'start'] as const;
export type PreviewStep = (typeof PREVIEW_STEPS)[number];

/**
 * The step a preview is at, or none (not starting, its page shown, or a container's app running, which
 * its status says). Before its session: `prepare` while the folder is looked at and Docker asked;
 * once the start is asked for (`launching`), an npm project builds and starts in that request
 * (`build`), a page of files starts (`start`), and a container's session is still being made
 * (`prepare`). After it: a container's terminal says when it builds and starts its services; any other
 * preview starts until its page has loaded. A start that failed failed at the step it was at.
 */
const START_STAGES: ReadonlySet<PreviewStartStage> = new Set(['snapshot', 'image', 'packages', 'install', 'build', 'collect', 'start']);

/** Parses one SSE `data:` frame emitted by `POST …/preview` (`Accept: text/event-stream`). */
export function parsePreviewStartEvent(raw: string): PreviewStartEvent | undefined {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!value || typeof value !== 'object') return undefined;
  const obj = value as Record<string, unknown>;
  if (obj.type === 'progress') {
    const stage = obj.stage as PreviewStartStage;
    const step = obj.step as PreviewStep;
    if (!START_STAGES.has(stage) || !PREVIEW_STEPS.includes(step)) return undefined;
    const done = typeof obj.done === 'number' && Number.isFinite(obj.done) ? Math.max(0, Math.floor(obj.done)) : undefined;
    const total = typeof obj.total === 'number' && Number.isFinite(obj.total) ? Math.max(0, Math.floor(obj.total)) : undefined;
    return {
      type: 'progress',
      stage,
      step,
      ...(done !== undefined ? { done } : {}),
      ...(total !== undefined ? { total } : {}),
    };
  }
  if (obj.type === 'ready' && obj.session && typeof obj.session === 'object') {
    const s = obj.session as Record<string, unknown>;
    if (typeof s.id === 'string' && typeof s.url === 'string' && typeof s.origin === 'string') {
      return { type: 'ready', session: obj.session as AppPreviewSession };
    }
    return undefined;
  }
  if (obj.type === 'error' && typeof obj.message === 'string') {
    const status = typeof obj.status === 'number' && Number.isInteger(obj.status) ? obj.status : 500;
    const code = typeof obj.code === 'string' ? obj.code : undefined;
    return { type: 'error', status, message: obj.message, ...(code ? { code } : {}) };
  }
  return undefined;
}

/** Monotonic completion percentage (0–100) for a live preview startup stage, or undefined when indeterminate. */
export function previewStartPercent(progress: PreviewStartProgress | undefined): number | undefined {
  if (!progress) return undefined;
  switch (progress.stage) {
    case 'snapshot':
      return 8;
    case 'image':
      return 15;
    case 'packages': {
      const total = progress.total ?? 0;
      if (total <= 0) return 20;
      const done = Math.min(total, Math.max(0, progress.done ?? 0));
      return Math.round(18 + (done / total) * 32);
    }
    case 'install':
      return 58;
    case 'build':
      return 76;
    case 'collect':
      return 90;
    case 'start':
      return 92;
  }
}

export function previewStep(o: {
  starting: boolean;
  launching: boolean;
  mode?: AppPreviewRequest['mode'];
  progress?: PreviewStartProgress;
  session: boolean;
  container: boolean;
  terminal?: TerminalState['phase'];
  loaded: boolean;
}): PreviewStep | undefined {
  if (!o.session) {
    if (!o.starting) return undefined;
    if (o.progress) return o.progress.step;
    if (!o.launching) return 'prepare';
    return o.mode === 'server' || o.mode === 'build' ? 'build' : o.mode === 'container' ? 'prepare' : 'start';
  }
  if (o.container) return o.terminal === undefined || o.terminal === 'building' ? 'build' : o.terminal === 'starting' ? 'start' : undefined;
  return o.loaded ? undefined : 'start';
}

/** The panel's width when dragged: at least 320 pixels, and the chat keeps at least 360. */
export const PREVIEW_MIN_WIDTH = 320;
export const CHAT_MIN_WIDTH = 360;

export function previewWidth(width: number, total: number): number {
  const max = Math.max(PREVIEW_MIN_WIDTH, total - CHAT_MIN_WIDTH);
  return Math.round(Math.min(max, Math.max(PREVIEW_MIN_WIDTH, width)));
}

/** This browser's dragged width, kept in localStorage. */
export const PREVIEW_WIDTH_KEY = 'relay:preview-width';

export function storedPreviewWidth(value: string | null): number | undefined {
  const width = Number(value);
  return value && Number.isFinite(width) && width >= PREVIEW_MIN_WIDTH && width <= 10000 ? Math.round(width) : undefined;
}

export function safePreviewSession(session: AppPreviewSession, parent: string): boolean {
  try {
    const url = new URL(session.url);
    const relay = new URL(parent);
    return Boolean(
      session.id &&
      ['http:', 'https:'].includes(url.protocol) &&
      url.origin === session.origin &&
      url.hostname !== relay.hostname &&
      !url.username &&
      !url.password &&
      (relay.protocol !== 'https:' || url.protocol === 'https:'),
    );
  } catch {
    return false;
  }
}

/** What `openPreviewTab()` uses of a tab `window.open()` gave. */
export interface PreviewTab {
  opener: unknown;
  location: { replace(url: string): void };
  close(): void;
}

/**
 * Opens the preview's page in a tab of its own, cut off from Relay's page (`open` is
 * `window.open(url, '_blank', features)`, `address` the server's single-use address for it). In a
 * browser, a blank tab opened within the click (one opened after waiting for the server is a blocked
 * popup), then sent to the address. The desktop app's window (`appWindow`) opens no blank page (its
 * guard refuses `about:blank`) and opens a page off the server in the default browser, so there the
 * address itself, once the server gave it, with no opener; `open()` then answers null, which is no
 * blocked popup. What went wrong: `'blocked'`, or the error.
 */
export async function openPreviewTab(o: {
  appWindow: boolean;
  open: (url: string, features?: string) => PreviewTab | null;
  address: () => Promise<string>;
}): Promise<'blocked' | Error | undefined> {
  const failure = (error: unknown) => (error instanceof Error ? error : new Error(String(error)));
  if (o.appWindow) {
    try {
      o.open(await o.address(), 'noopener,noreferrer');
    } catch (error) {
      return failure(error);
    }
    return undefined;
  }
  const tab = o.open('');
  if (!tab) return 'blocked';
  tab.opener = null;
  try {
    tab.location.replace(await o.address());
  } catch (error) {
    tab.close();
    return failure(error);
  }
  return undefined;
}

export function previewFrameError(
  event: { origin: string; source: unknown; data: unknown },
  frame: unknown,
  origin: string,
): string | undefined {
  if (!frame || event.source !== frame || event.origin !== origin) return;
  const data = event.data;
  if (
    !data ||
    typeof data !== 'object' ||
    !('type' in data) ||
    data.type !== 'relay-preview-error' ||
    !('message' in data) ||
    typeof data.message !== 'string'
  )
    return;
  const message = data.message.slice(0, 2048).replaceAll(origin, '').replaceAll(new URL(origin).hostname, '[preview]');
  return message.slice(0, 1000).trim() || undefined;
}

export function recordPreviewError(problems: string[], error: string): string[] {
  return problems.length >= 10 || problems.includes(error) ? problems : [...problems, error];
}

/** The agent's briefing treats this block as page output; page text cannot close it. */
export function previewErrorDraft(heading: string, folder: string, issues: string[], agentName?: string): string {
  const output = [folder, ...issues].join('\n').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  // Indented Markdown code keeps mentions inside diagnostics out of the chat's recipient list.
  const lines = output
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => '    ' + line)
    .join('\n');
  return `${agentName ? '@' + agentName + ' ' : ''}${heading}\n<preview_console>\n\n${lines}\n\n</preview_console>`;
}

/** Validates an element or region selection posted by the app preview's injected bridge (never auto-sends). */
export function previewFrameSelect(
  event: { origin: string; source: unknown; data: unknown },
  frame: unknown,
  origin: string,
): WidgetRegionSelection | undefined {
  if (!frame || event.source !== frame || event.origin !== origin) return;
  const data = event.data;
  if (!data || typeof data !== 'object' || !('type' in data) || data.type !== 'relay-preview-select' || !('selection' in data)) return;
  const parsed = parseRegionSelection(data.selection);
  if (!parsed) return;
  let host = '';
  try {
    host = new URL(origin).hostname;
  } catch {
    return;
  }
  const scrub = (s?: string) => (s ? s.replaceAll(origin, '').replaceAll(host, '[preview]').trim() || undefined : undefined);
  const elements = parsed.elements?.map((item) => scrub(item)).filter((item): item is string => Boolean(item));
  return {
    ...parsed,
    ...(parsed.text ? { text: scrub(parsed.text) } : {}),
    ...(parsed.snippet ? { snippet: scrub(parsed.snippet) } : {}),
    ...(parsed.pathname ? { pathname: scrub(parsed.pathname) } : {}),
    ...(elements?.length ? { elements } : {}),
  };
}

const escapePreviewXmlText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const indentPreviewCode = (s: string) =>
  escapePreviewXmlText(s)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => '    ' + line)
    .join('\n');
const previewMentionPrefix = (members: readonly string[]): string => {
  const unique = [...new Set(members.map((m) => m.trim().replace(/^@+/, '')).filter(Boolean))];
  return unique.length ? unique.map((m) => `@${m}`).join(' ') + ' ' : '';
};

/**
 * Formats a user-selected region/element from an app preview into a safe chat message tagging the
 * chosen Harness Relay members. All untrusted folder/entry/page data go inside the 4-space indented
 * code block (with bare wrapper tags) so `@mentions` inside the previewed app or path can never
 * hijack Markdown mention routing.
 */
export function previewAnnotationDraft(o: {
  folder: string;
  entry?: string;
  selection: WidgetRegionSelection;
  note: string;
  members: readonly string[];
  defaultPrompt: string;
}): string {
  const s = o.selection;
  const x2 = Math.min(100, Math.round((s.x + s.width) * 10) / 10);
  const y2 = Math.min(100, Math.round((s.y + s.height) * 10) / 10);
  const details: string[] = [`Folder: ${o.folder}`, ...(o.entry ? [`Entry: ${o.entry}`] : [])];
  if (s.pathname) details.push(`Page: ${s.pathname}`);
  if (s.mode === 'element') {
    const label = s.selector || s.tag || 'element';
    details.push(`Target: ${label}${s.text ? ` ("${s.text}")` : ''}`);
  } else {
    details.push('Target: selected region');
  }
  const vp = s.viewportWidth && s.viewportHeight ? ` (viewport ${s.viewportWidth}x${s.viewportHeight})` : '';
  details.push(`Area: x ${s.x}%-${x2}%, y ${s.y}%-${y2}%${vp}`);
  if (s.elements?.length) details.push(`Elements in region: ${s.elements.join('; ')}`);
  if (s.snippet) details.push(`Snippet: ${s.snippet}`);
  const instruction = o.note.trim() || o.defaultPrompt;
  return `${previewMentionPrefix(o.members)}${instruction}\n<preview_annotation>\n\n${indentPreviewCode(details.join('\n'))}\n\n</preview_annotation>`;
}

/**
 * Formats a manual file edit made in App Preview into a safe message tagging the chosen members so
 * the team can continue from the user's changes. All untrusted paths and code stay inside the
 * 4-space indented code block so `@mentions` inside them can never hijack routing.
 */
export function previewEditDraft(o: {
  folder: string;
  file: string;
  edited: string;
  saved: boolean;
  note?: string;
  members: readonly string[];
  heading: string;
}): string {
  const maxChars = 12_000;
  const body = o.edited.length > maxChars ? `${o.edited.slice(0, maxChars)}\n... (truncated, ${o.edited.length} chars total)` : o.edited;
  const lead = o.note?.trim() || o.heading;
  const meta = [`Folder: ${o.folder}`, `File: ${o.file}`, `Saved: ${o.saved ? 'yes' : 'no'}`].join('\n');
  return `${previewMentionPrefix(o.members)}${lead}\n<preview_edit>\n\n${indentPreviewCode(`${meta}\n\n${body}`)}\n\n</preview_edit>`;
}

function comparableFolderPath(path: string): string {
  const slashes = path.replace(/\\/g, '/').replace(/\/+$/, '');
  return /^[A-Za-z]:\//.test(slashes) || /^[A-Za-z]:$/.test(slashes) ? slashes.toLowerCase() : slashes;
}

/** Whether two preview folder paths name the same directory (case-insensitive on Windows drives). */
export function samePreviewFolder(a?: string, b?: string): boolean {
  if (!a || !b) return false;
  return comparableFolderPath(a) === comparableFolderPath(b);
}

/**
 * Whether a finished agent reply added, modified, or deleted any file inside the open app preview's
 * `folder` (accounting for both working directories and isolated agent/team worktrees).
 */
export function replyTouchesPreviewFolder(
  folder: string,
  msg: Pick<ChatMessage, 'author' | 'changes'>,
  worktrees?: Conversation['worktrees'],
): boolean {
  const target = comparableFolderPath(folder);
  if (!target || !msg.changes?.length) return false;
  const ownerKeys: string[] = [];
  if (msg.author.kind === 'agent') ownerKeys.push(msg.author.agentId);
  ownerKeys.push(TEAM_WORKTREE);
  for (const set of msg.changes) {
    if (!set.files.length) continue;
    const bases: string[] = set.isolated ? [] : [comparableFolderPath(set.root)];
    if (set.isolated && worktrees) {
      const setRoot = comparableFolderPath(set.root);
      for (const key of ownerKeys) {
        for (const wt of worktrees[key] ?? []) {
          if ((comparableFolderPath(wt.root) === setRoot || !wt.root) && (!set.branch || wt.branch === set.branch)) {
            bases.push(comparableFolderPath(wt.path));
          }
        }
      }
    }
    for (const base of bases) {
      if (!base) continue;
      for (const file of set.files) {
        const rel = file.path.replace(/\\/g, '/').replace(/^\/+/, '');
        if (!rel) continue;
        const full = `${base}/${rel}`;
        const cmpFull = /^[A-Za-z]:\//.test(full) ? full.toLowerCase() : full;
        if (cmpFull === target || cmpFull.startsWith(target + '/')) return true;
      }
    }
  }
  return false;
}

/**
 * Maps an app preview's absolute folder path to the matching conversation FileRoot id and relative
 * subfolder path (`''` when the preview folder is the root itself). Prefers the deepest matching root.
 * Optional `canonical` matches a root's resolved realpath (`FileListing.canonicalRoot`) so symlinked
 * working directories (e.g. macOS `/tmp` -> `/private/tmp`) resolve cleanly.
 */
export function locatePreviewFolder(
  roots: readonly FileRoot[],
  folder: string,
  canonical?: { root: string; path: string },
): { root: string; dir: string } | undefined {
  const target = comparableFolderPath(folder);
  if (!target) return undefined;
  let best: { root: string; dir: string; depth: number; writableRank: number } | undefined;
  const cleanFolder = folder.replace(/\\/g, '/').replace(/\/+$/, '');
  const tryBase = (rootId: string, rawPath: string, agentId?: string) => {
    const base = comparableFolderPath(rawPath);
    if (!base) return;
    const exact = target === base;
    if (!exact && !target.startsWith(base + '/')) return;
    const writableRank = agentId ? 0 : 1;
    if (best && (base.length < best.depth || (base.length === best.depth && writableRank <= best.writableRank))) return;
    const dir = exact ? '' : cleanFolder.slice(base.length + 1);
    best = { root: rootId, dir, depth: base.length, writableRank };
  };
  for (const r of roots) {
    tryBase(r.id, r.path, r.agentId);
    if (canonical && canonical.root === r.id && canonical.path && canonical.path !== r.path) {
      tryBase(r.id, canonical.path, r.agentId);
    }
  }
  return best && { root: best.root, dir: best.dir };
}

const PREVIEW_TEXT_EXTS = new Set([
  'html',
  'htm',
  'css',
  'scss',
  'less',
  'js',
  'mjs',
  'cjs',
  'jsx',
  'ts',
  'tsx',
  'json',
  'svg',
  'xml',
  'md',
  'txt',
  'py',
  'rb',
  'go',
  'rs',
  'java',
  'sh',
  'yaml',
  'yml',
  'toml',
  'env',
  'sql',
]);

/** Picks the best initial text file to open when the user switches to App Preview's Edit view. */
export function pickPreviewEditFile(entries: readonly FileEntry[], entry?: string): string | undefined {
  const files = entries.filter((e) => e.kind === 'file' && !e.link);
  if (!files.length) return undefined;
  const find = (name: string) => files.find((f) => f.name === name)?.name;
  if (entry && /\.html?$/i.test(entry)) {
    const exact = find(entry);
    if (exact) return exact;
  }
  const index = files.find((f) => /^index\.html?$/i.test(f.name))?.name;
  if (index) return index;
  if (entry) {
    const exact = find(entry);
    if (exact) return exact;
  }
  const textFile = files.find((f) => {
    if (/^(?:dockerfile|makefile)$/i.test(f.name)) return true;
    const dot = f.name.lastIndexOf('.');
    return dot > 0 && PREVIEW_TEXT_EXTS.has(f.name.slice(dot + 1).toLowerCase());
  });
  return textFile?.name;
}
