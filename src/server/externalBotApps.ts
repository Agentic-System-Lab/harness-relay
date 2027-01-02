/*
 * Self-contained MCP Apps (`io.modelcontextprotocol/ui`, SEP-1865) interactive HTML views
 * served by `/mcp/external` (`resources/list` and `resources/read`) so MCP Apps-capable bots
 * (Claude, ChatGPT / OpenAI Apps, VS Code Copilot, Goose, etc.) can render Harness Relay's
 * own responsive UI cards inside their chat window while non-UI clients transparently fall back
 * to the plain JSON text + `structuredContent`.
 *
 * Security invariants:
 * - Zero external network access (`_meta.ui.csp = {}`, no external fonts, scripts, or images).
 * - Zero `innerHTML` with untrusted data: every dynamic string is rendered strictly via `textContent`.
 * - Links are validated to `http:` or `https:` before setting `href` or sending `ui/open-link`.
 * - Views are strictly read-only / navigation-only: they never offer buttons to approve tools,
 *   send Outbox items, share worktrees into a project folder, or read/write secrets.
 */

import { EXTERNAL_BOT_APP_URIS, type ExternalBotAppUri } from '../shared/externalBots';

export const MCP_APP_EXTENSION_ID = 'io.modelcontextprotocol/ui';
export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app';

export interface ExternalBotAppResourceDef {
  uri: ExternalBotAppUri;
  name: string;
  description: string;
  mimeType: typeof MCP_APP_MIME_TYPE;
  _meta: {
    ui: {
      csp: Record<string, never>;
      prefersBorder: boolean;
    };
  };
}

export const EXTERNAL_BOT_APP_RESOURCES: readonly ExternalBotAppResourceDef[] = [
  {
    uri: EXTERNAL_BOT_APP_URIS.attention,
    name: 'Harness Relay — Attention & Workspace',
    description:
      'Interactive read-only card showing Harness Relay attention items (approvals, questions, outbox drafts, handbacks, project reviews) and workspace search matches.',
    mimeType: MCP_APP_MIME_TYPE,
    _meta: { ui: { csp: {}, prefersBorder: true } },
  },
  {
    uri: EXTERNAL_BOT_APP_URIS.project,
    name: 'Harness Relay — Project Board',
    description:
      'Interactive read-only Project Board card showing project goal, progress bar, execution tasks, Kanban cards, recent messages, and project attention items.',
    mimeType: MCP_APP_MIME_TYPE,
    _meta: { ui: { csp: {}, prefersBorder: true } },
  },
  {
    uri: EXTERNAL_BOT_APP_URIS.task,
    name: 'Harness Relay — Task Status',
    description:
      'Interactive read-only Task Status card showing live status, permission and budget badges, human-action alerts, and latest redacted reply summary.',
    mimeType: MCP_APP_MIME_TYPE,
    _meta: { ui: { csp: {}, prefersBorder: true } },
  },
];

/** Maps each External Bot MCP tool to its progressive-enhancement MCP App `ui://` view. */
export const EXTERNAL_BOT_TOOL_APP_URI: Readonly<Record<string, ExternalBotAppUri>> = {
  relay_get_attention: EXTERNAL_BOT_APP_URIS.attention,
  relay_ask_workspace: EXTERNAL_BOT_APP_URIS.attention,
  relay_list_conversations: EXTERNAL_BOT_APP_URIS.attention,
  relay_list_projects: EXTERNAL_BOT_APP_URIS.project,
  relay_get_project: EXTERNAL_BOT_APP_URIS.project,
  relay_create_project: EXTERNAL_BOT_APP_URIS.project,
  relay_plan_project: EXTERNAL_BOT_APP_URIS.project,
  relay_add_project_card: EXTERNAL_BOT_APP_URIS.project,
  relay_post_project_message: EXTERNAL_BOT_APP_URIS.project,
  relay_get_task_status: EXTERNAL_BOT_APP_URIS.task,
  relay_start_task: EXTERNAL_BOT_APP_URIS.task,
  relay_send_message: EXTERNAL_BOT_APP_URIS.task,
  relay_stop_task: EXTERNAL_BOT_APP_URIS.task,
  relay_ask_project: EXTERNAL_BOT_APP_URIS.task,
  relay_get_project_ask: EXTERNAL_BOT_APP_URIS.task,
};

const SHARED_CSS = `
:root {
  color-scheme: light dark;
  --bg: #fafafa;
  --surface: #ffffff;
  --surface-alt: #f4f4f6;
  --fg: #18181b;
  --muted: #52525b;
  --border: #e4e4e7;
  --accent: #2563eb;
  --accent-bg: rgba(37, 99, 235, 0.10);
  --ok: #15803d;
  --ok-bg: rgba(21, 128, 61, 0.11);
  --warn: #b45309;
  --warn-bg: rgba(217, 119, 6, 0.13);
  --danger: #b91c1c;
  --danger-bg: rgba(220, 38, 38, 0.11);
  --btn-bg: #18181b;
  --btn-fg: #ffffff;
  --radius: 12px;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --bg: #141416;
    --surface: #1c1c1f;
    --surface-alt: #242428;
    --fg: #f4f4f5;
    --muted: #a1a1aa;
    --border: #2e2e34;
    --accent: #60a5fa;
    --accent-bg: rgba(96, 165, 250, 0.16);
    --ok: #4ade80;
    --ok-bg: rgba(74, 222, 128, 0.14);
    --warn: #fbbf24;
    --warn-bg: rgba(251, 191, 36, 0.16);
    --danger: #f87171;
    --danger-bg: rgba(248, 113, 113, 0.16);
    --btn-bg: #f4f4f5;
    --btn-fg: #18181b;
  }
}
:root[data-theme="dark"] {
  --bg: #141416;
  --surface: #1c1c1f;
  --surface-alt: #242428;
  --fg: #f4f4f5;
  --muted: #a1a1aa;
  --border: #2e2e34;
  --accent: #60a5fa;
  --accent-bg: rgba(96, 165, 250, 0.16);
  --ok: #4ade80;
  --ok-bg: rgba(74, 222, 128, 0.14);
  --warn: #fbbf24;
  --warn-bg: rgba(251, 191, 36, 0.16);
  --danger: #f87171;
  --danger-bg: rgba(248, 113, 113, 0.16);
  --btn-bg: #f4f4f5;
  --btn-fg: #18181b;
}
*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: var(--bg);
  color: var(--fg);
  font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans TC", sans-serif;
  overflow-x: hidden;
  -webkit-font-smoothing: antialiased;
}
.shell {
  width: 100%;
  max-width: 760px;
  margin: 0 auto;
  padding: 12px;
}
.card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.brand {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  font-weight: 600;
  color: var(--muted);
  letter-spacing: 0.01em;
}
.title {
  margin: 0;
  font-size: 16px;
  font-weight: 650;
  line-height: 1.3;
  word-break: break-word;
}
.sub {
  margin: 0;
  font-size: 13px;
  color: var(--muted);
  word-break: break-word;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 600;
  border: 1px solid var(--border);
  background: var(--surface-alt);
  color: var(--muted);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pill.accent { background: var(--accent-bg); color: var(--accent); border-color: transparent; }
.pill.ok { background: var(--ok-bg); color: var(--ok); border-color: transparent; }
.pill.warn { background: var(--warn-bg); color: var(--warn); border-color: transparent; }
.pill.danger { background: var(--danger-bg); color: var(--danger); border-color: transparent; }
.banner {
  background: var(--warn-bg);
  border: 1px solid rgba(217, 119, 6, 0.30);
  border-radius: 10px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.banner-title { font-size: 12.5px; font-weight: 650; color: var(--warn); margin: 0; }
.banner-body { font-size: 12.5px; color: var(--fg); margin: 0; }
.stats {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}
.stat {
  background: var(--surface-alt);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 8px 10px;
  min-width: 0;
}
.stat-label { font-size: 11px; color: var(--muted); margin: 0; }
.stat-val { font-size: 17px; font-weight: 700; margin: 2px 0 0; line-height: 1.2; }
.progress-track {
  width: 100%;
  height: 7px;
  border-radius: 999px;
  background: var(--surface-alt);
  overflow: hidden;
  display: flex;
}
.progress-done { background: var(--ok); height: 100%; }
.progress-active { background: var(--accent); height: 100%; }
.progress-attn { background: var(--warn); height: 100%; }
.tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  border-bottom: 1px solid var(--border);
  padding-bottom: 8px;
}
.tab {
  appearance: none;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--muted);
  border-radius: 999px;
  padding: 5px 11px;
  min-height: 32px;
  font: 600 12px/1.2 inherit;
  cursor: pointer;
}
.tab[aria-selected="true"] {
  background: var(--btn-bg);
  color: var(--btn-fg);
  border-color: var(--btn-bg);
}
.list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.row {
  background: var(--surface-alt);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}
.row-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.row-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--fg);
  word-break: break-word;
}
.row-meta {
  font-size: 12px;
  color: var(--muted);
  word-break: break-word;
}
.reply-box {
  background: var(--surface-alt);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 10px 12px;
  font-size: 13px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}
.foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 4px;
  border-top: 1px solid var(--border);
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 7px 13px;
  min-height: 36px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--fg);
  font: 600 12.5px/1.2 inherit;
  text-align: center;
  text-decoration: none;
  cursor: pointer;
}
.btn.primary {
  background: var(--btn-bg);
  color: var(--btn-fg);
  border-color: var(--btn-bg);
}
.empty {
  padding: 16px 12px;
  text-align: center;
  color: var(--muted);
  font-size: 13px;
  background: var(--surface-alt);
  border-radius: 10px;
  border: 1px dashed var(--border);
}
.footnote {
  font-size: 11px;
  color: var(--muted);
}
@media (max-width: 520px) {
  .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 420px) {
  .shell { padding: 8px; }
  .card { padding: 12px; }
  .btn, .tab { min-height: 44px; padding: 8px 12px; }
  .btn { font-size: 12px; }
  .actions { width: 100%; }
  .btn.primary { flex: 1 1 auto; }
}
`;

const BRAND_SVG = `<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="4.5" cy="4.5" r="2.7" fill="#ef6c4d"/><circle cx="11.5" cy="4.5" r="2.7" fill="#4f7cff"/><circle cx="4.5" cy="11.5" r="2.7" fill="#22a06b"/><circle cx="11.5" cy="11.5" r="2.7" fill="#9b6bff"/></svg>`;

const SHARED_BRIDGE_JS = `
const PROTOCOL = '2026-01-26';
let rpcSeq = 1;
const pendingRpc = new Map();
let lastPayload = null;

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function safeHref(raw) {
  if (typeof raw !== 'string') return '';
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : '';
  } catch {
    return '';
  }
}

function postRpc(method, params) {
  if (!window.parent || window.parent === window) return Promise.resolve(null);
  const id = rpcSeq++;
  return new Promise((resolve) => {
    pendingRpc.set(id, resolve);
    window.parent.postMessage({ jsonrpc: '2.0', id, method, params: params || {} }, '*');
    setTimeout(() => {
      if (pendingRpc.has(id)) {
        pendingRpc.delete(id);
        resolve(null);
      }
    }, 8000);
  });
}

function postNotify(method, params) {
  if (!window.parent || window.parent === window) return;
  window.parent.postMessage({ jsonrpc: '2.0', method, params: params || {} }, '*');
}

function openExternal(url) {
  const safe = safeHref(url);
  if (!safe) return;
  if (window.parent && window.parent !== window) {
    postRpc('ui/open-link', { url: safe });
  } else {
    window.open(safe, '_blank', 'noopener,noreferrer');
  }
}

function makeOpenLink(url, label, primary) {
  const safe = safeHref(url);
  if (!safe) return null;
  const a = el('a', primary ? 'btn primary' : 'btn', label);
  a.href = safe;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.addEventListener('click', (ev) => {
    if (window.parent && window.parent !== window) {
      ev.preventDefault();
      openExternal(safe);
    }
  });
  return a;
}

function applyTheme(ctx) {
  if (ctx && (ctx.theme === 'dark' || ctx.theme === 'light')) {
    document.documentElement.setAttribute('data-theme', ctx.theme);
  }
}

function extractPayload(params) {
  if (!params || typeof params !== 'object') return null;
  if (params.structuredContent && typeof params.structuredContent === 'object') return params.structuredContent;
  const content = Array.isArray(params.content) ? params.content : [];
  for (const item of content) {
    if (item && item.type === 'text' && typeof item.text === 'string') {
      try { return JSON.parse(item.text); } catch { /* ignore */ }
    }
  }
  return params;
}

function notifySize() {
  const h = Math.ceil(document.documentElement.scrollHeight);
  postNotify('ui/notifications/size-changed', { height: h });
}

window.addEventListener('message', (ev) => {
  if (window.parent && window.parent !== window && ev.source !== window.parent) return;
  const msg = ev.data;
  if (!msg || typeof msg !== 'object') return;
  if (msg.id && pendingRpc.has(msg.id)) {
    const fn = pendingRpc.get(msg.id);
    pendingRpc.delete(msg.id);
    if (msg.result && msg.result.hostContext) applyTheme(msg.result.hostContext);
    fn(msg.result ?? null);
    return;
  }
  if (msg.method === 'ui/notifications/host-context-changed') {
    applyTheme(msg.params);
    return;
  }
  if (msg.method === 'ui/notifications/tool-result') {
    const data = extractPayload(msg.params);
    if (data) {
      lastPayload = data;
      render(data);
      notifySize();
    }
  }
});

(async () => {
  const initRes = await postRpc('ui/initialize', {
    appInfo: { name: 'harness-relay-mcp-app', version: '1.0.0' },
    appCapabilities: {},
    protocolVersion: PROTOCOL,
  });
  if (initRes && initRes.hostContext) applyTheme(initRes.hostContext);
  postNotify('ui/notifications/initialized', {});
  notifySize();
})();
`;

const ATTENTION_VIEW_JS = `
let activeFilter = 'all';

function priorityTone(p) {
  if (p === 'urgent' || p === 'high') return 'danger';
  if (p === 'normal' || p === 'medium') return 'warn';
  return 'accent';
}

function render(data) {
  const root = document.getElementById('app');
  root.replaceChildren();
  const card = el('section', 'card');

  const head = el('div', 'head');
  const brand = el('div', 'brand');
  brand.insertAdjacentHTML('afterbegin', ${JSON.stringify(BRAND_SVG)});
  brand.appendChild(el('span', '', 'Harness Relay'));
  head.appendChild(brand);

  const isWorkspace = typeof data.query === 'string';
  const isConvList = Array.isArray(data.conversations);
  const badgeText = isWorkspace ? 'Workspace Search' : isConvList ? 'Conversations' : 'Attention Digest';
  head.appendChild(el('span', 'pill accent', badgeText));
  card.appendChild(head);

  if (isWorkspace) {
    card.appendChild(el('h1', 'title', 'Workspace: "' + data.query + '"'));
    const stats = el('div', 'stats');
    const mkStat = (lbl, val) => {
      const s = el('div', 'stat');
      s.appendChild(el('p', 'stat-label', lbl));
      s.appendChild(el('p', 'stat-val', val));
      return s;
    };
    stats.appendChild(mkStat('Active runs', data.activeRuns ?? 0));
    stats.appendChild(mkStat('Needs you', data.attentionTotal ?? 0));
    stats.appendChild(mkStat('Projects', (data.matchingProjects || []).length));
    stats.appendChild(mkStat('Chats', (data.matchingConversations || []).length));
    card.appendChild(stats);

    const list = el('div', 'list');
    for (const p of data.matchingProjects || []) {
      const row = el('div', 'row');
      const top = el('div', 'row-top');
      top.appendChild(el('span', 'row-title', p.name || p.groupId));
      if (p.progress) top.appendChild(el('span', 'pill accent', p.progress.done + '/' + p.progress.total + ' done'));
      row.appendChild(top);
      if (p.goal) row.appendChild(el('div', 'row-meta', p.goal));
      const lnk = makeOpenLink(p.url, 'Open project ↗', false);
      if (lnk) row.appendChild(lnk);
      list.appendChild(row);
    }
    for (const c of data.matchingConversations || []) {
      const row = el('div', 'row');
      const top = el('div', 'row-top');
      top.appendChild(el('span', 'row-title', c.title || c.conversationId));
      top.appendChild(el('span', c.running ? 'pill accent' : c.needs ? 'pill warn' : 'pill', c.running ? 'Running' : c.needs || 'Idle'));
      row.appendChild(top);
      const lnk = makeOpenLink(c.url, 'Open chat ↗', false);
      if (lnk) row.appendChild(lnk);
      list.appendChild(row);
    }
    if (!list.childElementCount) list.appendChild(el('div', 'empty', 'No matching conversations, projects, or attention items.'));
    card.appendChild(list);
  } else if (isConvList) {
    card.appendChild(el('h1', 'title', 'Recent conversations (' + (data.total ?? data.conversations.length) + ')'));
    const list = el('div', 'list');
    for (const c of data.conversations) {
      const row = el('div', 'row');
      const top = el('div', 'row-top');
      top.appendChild(el('span', 'row-title', c.title || c.conversationId));
      const chips = el('div', 'chips');
      if (c.botSource && c.botSource.name) chips.appendChild(el('span', 'pill', c.botSource.name));
      chips.appendChild(el('span', c.running ? 'pill accent' : c.needs ? 'pill warn' : 'pill', c.running ? 'Running' : c.needs || 'Idle'));
      top.appendChild(chips);
      row.appendChild(top);
      const lnk = makeOpenLink(c.url, 'Open in Harness Relay ↗', false);
      if (lnk) row.appendChild(lnk);
      list.appendChild(row);
    }
    if (!list.childElementCount) list.appendChild(el('div', 'empty', 'No conversations yet.'));
    card.appendChild(list);
  } else {
    const items = Array.isArray(data.items) ? data.items : [];
    const total = data.total ?? items.length;
    card.appendChild(el('h1', 'title', total === 0 ? 'All clear — nothing needs you' : total + ' item' + (total === 1 ? '' : 's') + ' waiting for you'));
    card.appendChild(el('p', 'sub', 'Approvals, outbox sends, and project-folder shares always stay inside Harness Relay UI.'));

    const tabs = el('div', 'tabs');
    tabs.setAttribute('role', 'tablist');
    for (const [key, label] of [['all', 'All (' + items.length + ')'], ['urgent', 'Urgent'], ['project', 'Projects']]) {
      const btn = el('button', 'tab', label);
      btn.type = 'button';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(activeFilter === key));
      btn.addEventListener('click', () => { activeFilter = key; render(data); notifySize(); });
      tabs.appendChild(btn);
    }
    card.appendChild(tabs);

    const filtered = items.filter((it) => {
      if (activeFilter === 'urgent') return it.priority === 'urgent' || it.priority === 'high';
      if (activeFilter === 'project') return Boolean(it.groupId);
      return true;
    });
    const list = el('div', 'list');
    for (const it of filtered) {
      const row = el('div', 'row');
      const top = el('div', 'row-top');
      top.appendChild(el('span', 'row-title', it.title || it.kind));
      top.appendChild(el('span', 'pill ' + priorityTone(it.priority), it.kind || 'attention'));
      row.appendChild(top);
      if (it.detail) row.appendChild(el('div', 'row-meta', it.detail));
      const lnk = makeOpenLink(it.url, 'Review in Harness Relay ↗', true);
      if (lnk) {
        const act = el('div', 'actions');
        act.appendChild(lnk);
        row.appendChild(act);
      }
      list.appendChild(row);
    }
    if (!list.childElementCount) list.appendChild(el('div', 'empty', 'Nothing matching this filter.'));
    card.appendChild(list);
  }

  const foot = el('div', 'foot');
  foot.appendChild(el('span', 'footnote', 'Read-only MCP App · secrets automatically redacted'));
  const refresh = el('button', 'btn', 'Refresh');
  refresh.type = 'button';
  refresh.addEventListener('click', async () => {
    const res = await postRpc('tools/call', { name: isWorkspace ? 'relay_ask_workspace' : isConvList ? 'relay_list_conversations' : 'relay_get_attention', arguments: isWorkspace ? { query: data.query } : {} });
    const next = extractPayload(res);
    if (next) { lastPayload = next; render(next); notifySize(); }
  });
  foot.appendChild(refresh);
  card.appendChild(foot);
  root.appendChild(card);
}
`;

const PROJECT_VIEW_JS = `
let activeTab = 'tasks';

function cardTone(status) {
  if (status === 'done') return 'ok';
  if (status === 'doing') return 'accent';
  if (status === 'blocked') return 'danger';
  return '';
}

function render(data) {
  const root = document.getElementById('app');
  root.replaceChildren();
  const card = el('section', 'card');

  const head = el('div', 'head');
  const brand = el('div', 'brand');
  brand.insertAdjacentHTML('afterbegin', ${JSON.stringify(BRAND_SVG)});
  brand.appendChild(el('span', '', 'Harness Relay · Project'));
  head.appendChild(brand);

  // Project list view (from relay_list_projects)
  if (Array.isArray(data.projects)) {
    head.appendChild(el('span', 'pill accent', data.projects.length + ' project' + (data.projects.length === 1 ? '' : 's')));
    card.appendChild(head);
    card.appendChild(el('h1', 'title', 'Harness Relay Projects'));
    const list = el('div', 'list');
    for (const p of data.projects) {
      const row = el('div', 'row');
      const top = el('div', 'row-top');
      top.appendChild(el('span', 'row-title', p.name || p.groupId));
      const chips = el('div', 'chips');
      if (p.botSource && p.botSource.name) chips.appendChild(el('span', 'pill', p.botSource.name));
      if (p.progress) chips.appendChild(el('span', 'pill ok', p.progress.done + '/' + p.progress.total + ' done'));
      if (p.attentionCount > 0) chips.appendChild(el('span', 'pill warn', p.attentionCount + ' needs you'));
      top.appendChild(chips);
      row.appendChild(top);
      if (p.goal) row.appendChild(el('div', 'row-meta', p.goal));
      const lnk = makeOpenLink(p.url, 'Open Project Board ↗', false);
      if (lnk) row.appendChild(lnk);
      list.appendChild(row);
    }
    if (!list.childElementCount) list.appendChild(el('div', 'empty', 'No projects yet.'));
    card.appendChild(list);
    root.appendChild(card);
    return;
  }

  // Single Project Board view (from relay_get_project / relay_create_project / relay_add_project_card)
  const permLabel = (p) => (p === 'auto' ? 'Approve for me' : p === 'full' ? 'Full access' : p);
  const chipsTop = el('div', 'chips');
  if (data.botSource && data.botSource.name) chipsTop.appendChild(el('span', 'pill', data.botSource.name));
  if (data.permission) chipsTop.appendChild(el('span', 'pill ' + (data.permission === 'full' ? 'danger' : 'accent'), permLabel(data.permission)));
  if (data.budgetUsd !== undefined) chipsTop.appendChild(el('span', 'pill', 'Budget $' + data.budgetUsd));
  if (data.review === 'manual') chipsTop.appendChild(el('span', 'pill warn', 'Manual review'));
  head.appendChild(chipsTop);
  card.appendChild(head);

  card.appendChild(el('h1', 'title', data.name || (data.card ? 'Card added: ' + data.card.title : 'Project ' + (data.groupId || ''))));
  if (data.goal) card.appendChild(el('p', 'sub', data.goal));

  const threads = Array.isArray(data.threads) ? data.threads : [];
  const cards = Array.isArray(data.cards) ? data.cards : data.card ? [data.card] : [];
  const messages = Array.isArray(data.recentMessages) ? data.recentMessages : [];
  const attnItems = data.attention && Array.isArray(data.attention.items) ? data.attention.items : [];

  const doneCount = data.progress ? data.progress.done : threads.filter((t) => t.finished).length;
  const totalCount = data.progress ? data.progress.total : threads.length;
  const runningCount = threads.filter((t) => t.running).length;
  const attnCount = data.attention ? data.attention.total : attnItems.length;

  if (totalCount > 0 || cards.length > 0) {
    const track = el('div', 'progress-track');
    const denom = Math.max(1, totalCount);
    const donePct = Math.round((doneCount / denom) * 100);
    const runPct = Math.round((runningCount / denom) * 100);
    const attnPct = Math.min(100 - donePct - runPct, Math.round((attnCount / denom) * 100));
    if (donePct > 0) { const seg = el('div', 'progress-done'); seg.style.width = donePct + '%'; track.appendChild(seg); }
    if (runPct > 0) { const seg = el('div', 'progress-active'); seg.style.width = runPct + '%'; track.appendChild(seg); }
    if (attnPct > 0) { const seg = el('div', 'progress-attn'); seg.style.width = attnPct + '%'; track.appendChild(seg); }
    card.appendChild(track);

    const stats = el('div', 'stats');
    const mkStat = (lbl, val) => {
      const s = el('div', 'stat');
      s.appendChild(el('p', 'stat-label', lbl));
      s.appendChild(el('p', 'stat-val', val));
      return s;
    };
    stats.appendChild(mkStat('Tasks', doneCount + '/' + totalCount));
    stats.appendChild(mkStat('Running', runningCount));
    stats.appendChild(mkStat('Board cards', cards.length));
    stats.appendChild(mkStat('Needs you', attnCount));
    card.appendChild(stats);
  }

  if (attnCount > 0) {
    const banner = el('div', 'banner');
    banner.appendChild(el('p', 'banner-title', attnCount + ' project item' + (attnCount === 1 ? '' : 's') + ' waiting for your review'));
    banner.appendChild(el('p', 'banner-body', 'Approvals, task reviews, and sharing changes to the project folder stay inside Harness Relay UI.'));
    card.appendChild(banner);
  }

  const tabs = el('div', 'tabs');
  tabs.setAttribute('role', 'tablist');
  for (const [key, label] of [
    ['tasks', 'Tasks (' + threads.length + ')'],
    ['cards', 'Cards (' + cards.length + ')'],
    ['messages', 'Messages (' + messages.length + ')'],
  ]) {
    const btn = el('button', 'tab', label);
    btn.type = 'button';
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(activeTab === key));
    btn.addEventListener('click', () => { activeTab = key; render(data); notifySize(); });
    tabs.appendChild(btn);
  }
  card.appendChild(tabs);

  const list = el('div', 'list');
  if (activeTab === 'tasks') {
    for (const th of threads) {
      const row = el('div', 'row');
      const top = el('div', 'row-top');
      top.appendChild(el('span', 'row-title', th.title || th.conversationId));
      const chips = el('div', 'chips');
      if (th.botSource && th.botSource.name) chips.appendChild(el('span', 'pill', th.botSource.name));
      const stateLabel = th.running ? 'Running' : th.finished ? 'Done' : th.needs ? th.needs : th.held ? 'Waiting' : 'Idle';
      const stateTone = th.running ? 'accent' : th.finished ? 'ok' : th.needs || th.stalled ? 'warn' : '';
      chips.appendChild(el('span', 'pill ' + stateTone, stateLabel));
      top.appendChild(chips);
      row.appendChild(top);
      if (th.purpose) row.appendChild(el('div', 'row-meta', th.purpose));
      if (th.unshared) row.appendChild(el('div', 'row-meta', 'Has unshared worktree changes — review in Harness Relay to share.'));
      list.appendChild(row);
    }
    if (!list.childElementCount) list.appendChild(el('div', 'empty', 'No execution tasks in this project yet.'));
  } else if (activeTab === 'cards') {
    for (const c of cards) {
      const row = el('div', 'row');
      const top = el('div', 'row-top');
      top.appendChild(el('span', 'row-title', c.title));
      top.appendChild(el('span', 'pill ' + cardTone(c.status), c.status || 'todo'));
      row.appendChild(top);
      if (c.notes) row.appendChild(el('div', 'row-meta', c.notes));
      if (c.author) row.appendChild(el('div', 'row-meta', 'Added by ' + c.author));
      list.appendChild(row);
    }
    if (!list.childElementCount) list.appendChild(el('div', 'empty', 'No board cards yet.'));
  } else {
    for (const m of messages) {
      const row = el('div', 'row');
      const top = el('div', 'row-top');
      top.appendChild(el('span', 'row-title', m.from || 'Project'));
      if (m.toUser) top.appendChild(el('span', 'pill warn', 'For you'));
      row.appendChild(top);
      row.appendChild(el('div', 'row-meta', m.text || ''));
      list.appendChild(row);
    }
    if (!list.childElementCount) list.appendChild(el('div', 'empty', 'No project messages yet.'));
  }
  card.appendChild(list);

  const foot = el('div', 'foot');
  foot.appendChild(el('span', 'footnote', 'Read-only MCP App · worktree sharing stays in Harness Relay UI'));
  const actions = el('div', 'actions');
  if (data.groupId) {
    const refresh = el('button', 'btn', 'Refresh');
    refresh.type = 'button';
    refresh.addEventListener('click', async () => {
      const res = await postRpc('tools/call', { name: 'relay_get_project', arguments: { groupId: data.groupId } });
      const next = extractPayload(res);
      if (next) { lastPayload = next; render(next); notifySize(); }
    });
    actions.appendChild(refresh);
  }
  const openBtn = makeOpenLink(data.url, 'Open Project Board ↗', true);
  if (openBtn) actions.appendChild(openBtn);
  foot.appendChild(actions);
  card.appendChild(foot);
  root.appendChild(card);
}
`;

const TASK_VIEW_JS = `
function statusTone(st) {
  if (st === 'done') return 'ok';
  if (st === 'running' || st === 'streaming' || st === 'queued') return 'accent';
  if (st === 'needs_user') return 'warn';
  if (st === 'error') return 'danger';
  return '';
}

function render(data) {
  const root = document.getElementById('app');
  root.replaceChildren();
  const card = el('section', 'card');

  const head = el('div', 'head');
  const brand = el('div', 'brand');
  brand.insertAdjacentHTML('afterbegin', ${JSON.stringify(BRAND_SVG)});
  brand.appendChild(el('span', '', data.askId ? 'Harness Relay · Ask Project' : 'Harness Relay · Task'));
  head.appendChild(brand);

  const permLabel = (p) => (p === 'auto' ? 'Approve for me' : p === 'full' ? 'Full access' : p);
  const chips = el('div', 'chips');
  if (data.status) chips.appendChild(el('span', 'pill ' + statusTone(data.status), data.status.replace(/_/g, ' ')));
  if (data.permission) chips.appendChild(el('span', 'pill' + (data.permission === 'full' ? ' danger' : ''), permLabel(data.permission)));
  if (data.budgetUsd !== undefined) chips.appendChild(el('span', 'pill', 'Budget $' + data.budgetUsd));
  if (data.botSource && data.botSource.name) chips.appendChild(el('span', 'pill', data.botSource.name));
  head.appendChild(chips);
  card.appendChild(head);

  card.appendChild(el('h1', 'title', data.title || (data.askId ? 'Ask the Project (' + (data.leadName || 'Lead') + ')' : 'Task ' + (data.conversationId || ''))));
  if (data.projectName || data.group) {
    card.appendChild(el('p', 'sub', (data.projectName ? 'Project: ' + data.projectName : 'Group: ' + data.group)));
  }

  const needs = Array.isArray(data.needsHuman) ? data.needsHuman : [];
  if (needs.length > 0) {
    const banner = el('div', 'banner');
    banner.appendChild(el('p', 'banner-title', 'Waiting for your confirmation in Harness Relay (' + needs.join(', ') + ')'));
    banner.appendChild(
      el(
        'p',
        'banner-body',
        data.humanActionNote || 'External bots cannot approve tool calls, send outbox items, or access secrets.',
      ),
    );
    card.appendChild(banner);
  }

  if (Array.isArray(data.messages) && data.messages.length > 0) {
    const list = el('div', 'list');
    for (const m of data.messages) {
      const row = el('div', 'row');
      const top = el('div', 'row-top');
      top.appendChild(el('span', 'row-title', m.role === 'user' ? 'Question' : (data.leadName || 'Lead member')));
      if (m.status) top.appendChild(el('span', 'pill ' + statusTone(m.status), m.status));
      row.appendChild(top);
      row.appendChild(el('div', 'row-meta', m.text || (m.status === 'streaming' ? 'Lead member is answering…' : '')));
      list.appendChild(row);
    }
    card.appendChild(list);
  } else if (data.latestReply && data.latestReply.summary) {
    const meta = el('p', 'sub', 'Latest reply from ' + (data.latestReply.author || 'team'));
    card.appendChild(meta);
    card.appendChild(el('div', 'reply-box', data.latestReply.summary));
  } else if (data.stopped) {
    card.appendChild(el('div', 'empty', 'Task run stopped.'));
  } else {
    card.appendChild(el('div', 'empty', data.status === 'queued' ? 'Queued behind active runs — will start automatically.' : 'Team is working asynchronously in Harness Relay…'));
  }

  const foot = el('div', 'foot');
  foot.appendChild(el('span', 'footnote', 'Read-only MCP App · secrets automatically redacted'));
  const actions = el('div', 'actions');
  if (data.conversationId) {
    const refresh = el('button', 'btn', 'Refresh');
    refresh.type = 'button';
    refresh.addEventListener('click', async () => {
      const res = await postRpc('tools/call', { name: 'relay_get_task_status', arguments: { conversationId: data.conversationId } });
      const next = extractPayload(res);
      if (next) { lastPayload = next; render(next); notifySize(); }
    });
    actions.appendChild(refresh);
  } else if (data.groupId && data.askId) {
    const refresh = el('button', 'btn', 'Refresh');
    refresh.type = 'button';
    refresh.addEventListener('click', async () => {
      const res = await postRpc('tools/call', { name: 'relay_get_project_ask', arguments: { groupId: data.groupId, askId: data.askId } });
      const next = extractPayload(res);
      if (next) { lastPayload = next; render(next); notifySize(); }
    });
    actions.appendChild(refresh);
  }
  const openBtn = makeOpenLink(data.url, needs.length > 0 ? 'Review & Confirm in Harness Relay ↗' : 'Open in Harness Relay ↗', true);
  if (openBtn) actions.appendChild(openBtn);
  foot.appendChild(actions);
  card.appendChild(foot);
  root.appendChild(card);
}
`;

function wrapDocument(title: string, viewScript: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${title}</title>
<style>${SHARED_CSS}</style>
</head>
<body>
<main class="shell" id="app"><section class="card"><div class="empty">Waiting for Harness Relay data…</div></section></main>
<script>
(() => {
${SHARED_BRIDGE_JS}
${viewScript}
})();
</script>
</body>
</html>`;
}

const RENDERED_APPS: Readonly<Record<ExternalBotAppUri, string>> = {
  [EXTERNAL_BOT_APP_URIS.attention]: wrapDocument('Harness Relay — Attention & Workspace', ATTENTION_VIEW_JS),
  [EXTERNAL_BOT_APP_URIS.project]: wrapDocument('Harness Relay — Project Board', PROJECT_VIEW_JS),
  [EXTERNAL_BOT_APP_URIS.task]: wrapDocument('Harness Relay — Task Status', TASK_VIEW_JS),
};

/** Returns the self-contained MCP App HTML document for a known `ui://` URI, or `undefined` if unknown. */
export function renderExternalBotAppHtml(uri: string): string | undefined {
  return (RENDERED_APPS as Record<string, string | undefined>)[uri];
}
