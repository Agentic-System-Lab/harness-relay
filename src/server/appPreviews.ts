import { randomBytes, timingSafeEqual } from 'node:crypto';
import { STATUS_CODES, type IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { HttpError } from './errors';
import { t } from './i18n';
import { join } from 'node:path';
import { PUBLISH_CHANGED, type AppPreviewRequest, type GatewayTier, type PreviewStartProgress } from '../shared/types';
import { IFRAME_REGION_CAPTURE_JS } from '../shared/ui';
import { previewDigest, previewFileResponse, previewSnapshot } from './previewFiles';
import type { PreviewForPublish } from './publish';
import { startContainerPreview, type PreviewTerminal } from './previewContainer';
import { PreviewCleanupError, startPreviewRuntime } from './previewRuntime';
import type { PreviewTarget } from './previewTarget';

type Service = Awaited<ReturnType<typeof startPreviewRuntime>> & { terminal?: PreviewTerminal };
interface Session {
  conversation: string;
  address: URL;
  parent: string;
  ticket: string;
  /** Single-use addresses that open its page in a tab of its own, each until its time (see `tab`). */
  tabTickets: Map<string, number>;
  /** The app's WebSocket connections now open (see `upgrade`). */
  tunnels: Set<Duplex>;
  cookie: string;
  cookieMessage: string;
  failedMessage: string;
  controller: AbortController;
  expires: number;
  idle: number;
  pending: Promise<void>;
  service?: Service;
  retryCleanup?: () => Promise<void>;
  closing?: Promise<void>;
  requests: number;
  live?: () => boolean;
  /** The signed-in browser that started it: only that one reads and types into its terminal. */
  browser?: string;
  /** What it was started from, and its snapshot's digest: publishing takes the same files again. */
  target: PreviewTarget;
  digest?: string;
  /** Its static page's own files only (`PreviewSnapshot.partial`). */
  partial?: boolean;
  /** Its page has answered (a container's, once its port opened; the others once they started). */
  pageSeen: boolean;
  /** Lifecycle phase observed by `observe()`. */
  phase: 'starting' | 'building' | 'running' | 'exited' | 'failed';
  /** Exit code when a container preview's main process exited. */
  exitCode?: number;
  /** Last container/runtime error when a phase fails or exits abnormally. */
  phaseError?: string;
  /** Bounded plain-text tail of container terminal output for read-only observation. */
  logText: string;
  /** Bounded list of browser console / upstream runtime errors reported for this preview session. */
  consoleErrors: string[];
  unsubscribe?: () => void;
  readyWaiters: Set<() => void>;
}

/** Read-only HTTP GET probe snapshot against a running preview's internal service. */
export interface PreviewProbeResult {
  httpStatus?: number;
  contentType?: string;
  title?: string;
  bodySnippet?: string;
  error?: string;
}

/**
 * Structured read-only observation of one conversation's active app preview (`AppPreviews.observe()`).
 * Bound to the preview's exact id and snapshot digest (`snapshotVersion`).
 */
export interface PreviewObservation {
  active: true;
  previewId: string;
  snapshotVersion: string;
  mode: AppPreviewRequest['mode'];
  targetPath: string;
  status: 'starting' | 'building' | 'running' | 'exited' | 'failed';
  exitCode?: number;
  phaseError?: string;
  pageReady: boolean;
  urlPath: string;
  logs: string;
  consoleErrors: string[];
  probe?: PreviewProbeResult;
}

/**
 * Access boundary for the `preview_observe` tool: strictly read-only (`tier === 'read'`) and
 * allowed ONLY when the preview session belongs to the turn's own conversation.
 * Mirrors `preview_observe_allowed` in `bend/security.bend`.
 */
export function previewObserveAllowed(previewConvId: string | undefined, turnConvId: string, tier: GatewayTier): boolean {
  return tier === 'read' && previewConvId !== undefined && previewConvId === turnConvId;
}

/**
 * Validates a relative URL path for read-only preview observation probes.
 * Never accepts full URLs, protocol-relative paths (`//...`), whitespace, or control characters.
 */
export function sanitizePreviewProbePath(raw: unknown): string {
  if (typeof raw !== 'string') return '/';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512 || /[\x00-\x1f\x7f\\\s]/.test(trimmed) || !trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return '/';
  }
  try {
    if (new URL(trimmed, 'http://preview.invalid').origin !== 'http://preview.invalid') return '/';
  } catch {
    return '/';
  }
  return trimmed;
}

const ANSI_ESCAPE_RE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;
const OBSERVE_LOG_CAP = 16_384;
const OBSERVE_MAX_CONSOLE_ERRORS = 50;
const OBSERVE_CONSOLE_ERROR_CHARS = 1000;
const OBSERVE_PROBE_TIMEOUT_MS = 5000;
const OBSERVE_PROBE_MAX_BYTES = 8192;
const OBSERVE_PROBE_SNIPPET_CHARS = 2000;

function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_RE, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function appendObservedLog(current: string, chunk: string): string {
  const clean = stripAnsi(chunk);
  if (!clean) return current;
  const next = current + clean;
  return next.length > OBSERVE_LOG_CAP ? Buffer.from(next.slice(next.length - OBSERVE_LOG_CAP), 'utf8').toString('utf8') : next;
}

function pushConsoleError(list: string[], message: string): boolean {
  const trimmed = message
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, OBSERVE_CONSOLE_ERROR_CHARS);
  if (!trimmed) return false;
  if (list.includes(trimmed)) return false;
  if (list.length >= OBSERVE_MAX_CONSOLE_ERRORS) list.shift();
  list.push(trimmed);
  return true;
}

function isReadableContentType(contentType: string): boolean {
  const mime = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  return (
    !mime ||
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/javascript' ||
    mime === 'application/xml' ||
    mime.endsWith('+json') ||
    mime.endsWith('+xml')
  );
}

function extractHtmlTitle(html: string): string | undefined {
  const m = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = m?.[1]?.replace(/\s+/g, ' ').trim();
  return title ? title.slice(0, 200) : undefined;
}

async function readBoundedText(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const take = Math.min(value.byteLength, maxBytes - total);
      chunks.push(take === value.byteLength ? value : value.subarray(0, take));
      total += take;
      if (total >= maxBytes) break;
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The member's folder inside its workspace root, both relative to the same working directory. */
function workspaceIn(root: string, folder: string): string {
  const prefix = root ? root + '/' : '';
  if (!folder.startsWith(prefix) || folder.length === prefix.length) throw new HttpError(400, t().previewTarget);
  return folder.slice(prefix.length);
}

/** Maximum concurrent in-flight HTTP requests accepted per preview session (bounded for HTTP/2 asset fan-outs). */
export const PREVIEW_MAX_INFLIGHT = 64;

const COOKIE = '__Host-relay-preview';
const OPEN = '/.relay-preview/open/';
const IDLE = 30 * 60_000;
const MAX_AGE = 2 * 60 * 60_000;
/** How long the address for a new tab can be opened, and how many may wait at once. */
const TAB_TICKET = 60_000;
const TAB_TICKETS = 8;

/** A preview hostname: `p-….localhost`, or one under the remote preview domain. */
export function isPreviewHost(host: string, domain?: string): boolean {
  const name = host.toLowerCase().split(':')[0]?.replace(/\.$/, '') ?? '';
  return (name.startsWith('p-') && name.endsWith('.localhost')) || Boolean(domain && name.endsWith('.' + domain));
}

function headersFor(parent: string, address?: URL) {
  return new Headers({
    // Tell reverse proxies and CDNs (such as Cloudflare Web Analytics) not to rewrite preview HTML.
    'cache-control': 'no-store, no-transform',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'permissions-policy': 'camera=(), microphone=(), geolocation=(), display-capture=(), usb=(), payment=()',
    'content-security-policy':
      "sandbox allow-scripts allow-forms allow-same-origin; default-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob: data:; font-src 'self' data:; connect-src 'self' blob: data:" +
      // Its own WebSocket origin, spelled out for the browsers whose 'self' leaves ws: out.
      (address ? ' ' + (address.protocol === 'https:' ? 'wss://' : 'ws://') + address.host : '') +
      "; form-action 'self'; base-uri 'self'; worker-src 'none'; frame-ancestors " +
      parent,
  });
}

function bridge(parent: string, initialError?: string): string {
  return (
    '<script>(()=>{const relay=' +
    JSON.stringify(parent) +
    ';const ParseURL=URL;' +
    'let annotOn=false,annotBox=null,annotDrag=null,dragStart=null,suppressClick=0,annotSeq=0;' +
    IFRAME_REGION_CAPTURE_JS +
    'const mkOverlay=id=>{const el=document.createElement("div");el.id=id;el.style.cssText="position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #2563eb;background:rgba(37,99,235,0.12);border-radius:4px;display:none;box-sizing:border-box";document.documentElement.appendChild(el);return el};' +
    'const boxRect=(el,r)=>{el.style.display="block";el.style.left=r.left+"px";el.style.top=r.top+"px";el.style.width=Math.max(2,r.width)+"px";el.style.height=Math.max(2,r.height)+"px"};' +
    'const cssPath=el=>{const parts=[];let cur=el;for(let d=0;cur&&cur.nodeType===1&&d<5;d++){let s=String(cur.tagName||"").toLowerCase();if(cur.id){s+="#"+String(cur.id).slice(0,40);parts.unshift(s);break}if(cur.classList&&cur.classList.length){s+="."+[...cur.classList].slice(0,2).map(c=>String(c).slice(0,30)).join(".")}parts.unshift(s);cur=cur.parentElement}return parts.join(" > ").slice(0,200)};' +
    'const pct=(n,den)=>den>0?Math.max(0,Math.min(100,Math.round((n/den)*1000)/10)):0;' +
    'const clearAnnot=()=>{annotSeq++;dragStart=null;if(annotBox)annotBox.style.display="none";if(annotDrag)annotDrag.style.display="none"};' +
    'const setAnnot=(on,clear)=>{annotOn=on;if(clear||!on)clearAnnot();if(typeof document==="undefined"||!document.documentElement)return;document.documentElement.style.cursor=on?"crosshair":"";if(on){if(!annotBox||!annotBox.isConnected)annotBox=mkOverlay("__relay_annot_box");if(!annotDrag||!annotDrag.isConnected)annotDrag=mkOverlay("__relay_annot_drag")}};' +
    'const pickTarget=(x,y)=>{if(typeof document==="undefined"||typeof document.elementFromPoint!=="function")return null;const el=document.elementFromPoint(x,y);if(!el||el===annotBox||el===annotDrag||el===document.documentElement)return null;return el};' +
    'const sendSelect=selection=>{if(parent!==window)parent.postMessage({type:"relay-preview-select",selection},relay)};' +
    'const emitSelect=(payload,l,t,w,h)=>{const seq=++annotSeq;captureRegion(l,t,w,h,shot=>{if(!annotOn||seq!==annotSeq)return;sendSelect(shot?Object.assign({},payload,{screenshot:shot}):payload)})};' +
    'addEventListener("message",e=>{if(e.source!==parent||e.origin!==relay)return;if(e.data==="relay-preview-reload"){location.reload();return}if(e.data&&typeof e.data==="object"&&e.data.type==="relay-preview-annotate")setAnnot(Boolean(e.data.active),Boolean(e.data.clear))});' +
    'addEventListener("pointermove",e=>{if(!annotOn)return;if(dragStart){const l=Math.min(dragStart.x,e.clientX),t=Math.min(dragStart.y,e.clientY),w=Math.abs(e.clientX-dragStart.x),h=Math.abs(e.clientY-dragStart.y);if(w>=8||h>=8){if(annotBox)annotBox.style.display="none";if(annotDrag)boxRect(annotDrag,{left:l,top:t,width:w,height:h});return}}const el=pickTarget(e.clientX,e.clientY);if(el&&annotBox)boxRect(annotBox,el.getBoundingClientRect())},true);' +
    'addEventListener("pointerdown",e=>{if(!annotOn||e.button!==0)return;e.preventDefault();e.stopPropagation();clearAnnot();dragStart={x:e.clientX,y:e.clientY,el:pickTarget(e.clientX,e.clientY)}},true);' +
    'addEventListener("pointerup",e=>{if(!annotOn||!dragStart)return;e.preventDefault();e.stopPropagation();suppressClick=Date.now()+400;const st=dragStart;dragStart=null;const vw=Math.max(1,typeof innerWidth==="number"?innerWidth:1),vh=Math.max(1,typeof innerHeight==="number"?innerHeight:1);const path=typeof location!=="undefined"&&typeof location.pathname==="string"?location.pathname.slice(0,200):"";const l=Math.min(st.x,e.clientX),t=Math.min(st.y,e.clientY),w=Math.abs(e.clientX-st.x),h=Math.abs(e.clientY-st.y);if(w>=10&&h>=10){const els=[];try{for(const node of document.querySelectorAll("h1,h2,h3,h4,p,button,a,input,select,textarea,label,canvas,svg,table,section,li")){if(els.length>=5)break;const r=node.getBoundingClientRect();if(r.width<=0||r.height<=0)continue;if(r.right>=l&&r.left<=l+w&&r.bottom>=t&&r.top<=t+h){const txt=(node.innerText||node.getAttribute("aria-label")||"").replace(/\\s+/g," ").trim().slice(0,50);els.push(cssPath(node)+(txt?" (\\""+txt+"\\")":""))}}}catch{}emitSelect({mode:"region",x:pct(l,vw),y:pct(t,vh),width:pct(w,vw),height:pct(h,vh),viewportWidth:vw,viewportHeight:vh,elements:els,pathname:path||undefined},l,t,w,h);return}const el=st.el||pickTarget(e.clientX,e.clientY);if(!el)return;const r=el.getBoundingClientRect();if(annotBox)boxRect(annotBox,r);if(annotDrag)annotDrag.style.display="none";const txt=(el.innerText||el.getAttribute("aria-label")||"").replace(/\\s+/g," ").trim().slice(0,160);const snip=(el.outerHTML||"").replace(/\\s+/g," ").trim().slice(0,300);emitSelect({mode:"element",selector:cssPath(el),tag:String(el.tagName||"").toLowerCase(),text:txt||undefined,snippet:snip||undefined,x:pct(r.left,vw),y:pct(r.top,vh),width:pct(r.width,vw),height:pct(r.height,vh),viewportWidth:vw,viewportHeight:vh,pathname:path||undefined},r.left,r.top,r.width,r.height)},true);' +
    'addEventListener("click",e=>{if(annotOn||Date.now()<suppressClick){e.preventDefault();e.stopPropagation()}},true);' +
    'let count=0;' +
    'const report=value=>{if(parent!==window&&count++<50)parent.postMessage({type:"relay-preview-error",message:String(value).slice(0,2048)},relay)};' +
    (initialError ? 'report(' + JSON.stringify(initialError).replace(/</g, '\\u003c') + ');' : '') +
    'const str=v=>typeof v==="string"?v:v&&typeof v.baseVal==="string"?v.baseVal:"";' +
    'const isProxyScript=(el,resolved)=>{' +
    'if(String(el.tagName||"").toLowerCase()!=="script")return false;' +
    'if(typeof el.hasAttribute==="function"&&el.hasAttribute("data-cf-beacon"))return true;' +
    'if(!resolved)return false;' +
    'try{const u=new ParseURL(resolved,location.href);' +
    'if(u.hostname==="static.cloudflareinsights.com"||u.hostname==="cloudflareinsights.com")return true;' +
    'if(u.origin===location.origin&&u.pathname.startsWith("/cdn-cgi/"))return true}catch{}' +
    'return false};' +
    'addEventListener("error",e=>{' +
    'if(e.message)return report(e.message);' +
    'const t=e.target;' +
    'if(t&&t.nodeType===1){' +
    'const attr=typeof t.getAttribute==="function"?(t.getAttribute("src")||t.getAttribute("href")||t.getAttribute("data")||"").trim():"";' +
    'const resolved=str(t.currentSrc)||str(t.src)||str(t.href)||attr;' +
    'if(isProxyScript(t,resolved))return;' +
    'const tag=String(t.tagName||"").toLowerCase();' +
    'const raw=(attr||resolved).trim();' +
    'const shown=raw?(/^data:/i.test(raw)?raw.slice(0,48)+(raw.length>48?"...":""):raw.slice(0,300)).replace(/[\\r\\n]+/g," "):"";' +
    'return report(tag?"Resource failed to load: <"+tag+">"+(shown?" "+shown:""):"Resource failed to load")}' +
    'report("Resource failed to load")},true);' +
    'addEventListener("unhandledrejection",e=>report(e.reason));' +
    'const original=console.error;console.error=(...args)=>{original.apply(console,args);report(args.join(" "))}})()</script>'
  );
}

/** Whether a preview request is a browser document navigation (iframe or top-level tab), never an API fetch/XHR. */
export function isDocumentNavigation(request: Request): boolean {
  if (request.method !== 'GET') return false;
  const mode = request.headers.get('sec-fetch-mode')?.toLowerCase();
  const dest = request.headers.get('sec-fetch-dest')?.toLowerCase();
  if (mode === 'navigate' || dest === 'iframe' || dest === 'document') return true;
  if (mode || dest) return false;
  return Boolean(request.headers.get('accept')?.toLowerCase().includes('text/html'));
}

const HTML_VISIBILITY_SCAN_LIMIT = 65_536;
const NON_VISIBLE_CONTAINERS = new Set(['head', 'title', 'script', 'style', 'noscript', 'template']);

/**
 * Single-pass linear-time (`O(N)`) check for whether an HTML document contains any visible text
 * outside `<head>`, `<title>`, `<script>`, `<style>`, `<noscript>`, `<template>`, and comments.
 * Bounded to `HTML_VISIBILITY_SCAN_LIMIT` chars so malformed/huge responses never stall the event loop.
 */
function hasVisibleHtmlBody(html: string): boolean {
  const text = html.length > HTML_VISIBILITY_SCAN_LIMIT ? html.slice(0, HTML_VISIBILITY_SCAN_LIMIT) : html;
  const lower = text.toLowerCase();
  const len = text.length;
  let i = 0;
  let skipUntilTag: string | undefined;
  while (i < len) {
    if (skipUntilTag) {
      const close = lower.indexOf('</' + skipUntilTag, i);
      if (close < 0) return false;
      const gt = text.indexOf('>', close + 2 + skipUntilTag.length);
      if (gt < 0) return false;
      i = gt + 1;
      skipUntilTag = undefined;
      continue;
    }
    const ch = text[i]!;
    if (ch === '<') {
      if (text.startsWith('<!--', i)) {
        const end = text.indexOf('-->', i + 4);
        if (end < 0) return false;
        i = end + 3;
        continue;
      }
      const gt = text.indexOf('>', i + 1);
      if (gt < 0) return false;
      let j = i + 1;
      while (j < gt && text[j] === ' ') j++;
      if (text[j] !== '/' && text[j] !== '!') {
        let k = j;
        while (k < gt && /[a-z0-9]/i.test(text[k]!)) k++;
        const tag = lower.slice(j, k);
        if (NON_VISIBLE_CONTAINERS.has(tag) && text[gt - 1] !== '/') {
          skipUntilTag = tag;
        }
      }
      i = gt + 1;
      continue;
    }
    if (!/\s/.test(ch)) return true;
    i++;
  }
  return false;
}

/**
 * Whether an upstream HTTP error on a document navigation would otherwise render a silent blank screen
 * (empty body, `<head>`/`<title>`-only HTML, or non-HTML error response) and must be wrapped in Relay's
 * diagnostic error page. Mirrors `preview_error_page_needed` in `bend/security.bend`.
 */
export function shouldRenderPreviewErrorPage(
  status: number,
  isDocNav: boolean,
  contentType: string | undefined,
  bodyText: string,
): boolean {
  if (status < 400 || !isDocNav) return false;
  const mime = contentType?.split(';')[0]?.trim().toLowerCase() ?? '';
  if (mime !== 'text/html') return true;
  return !hasVisibleHtmlBody(bodyText);
}

/** Cap on buffered HTML responses for preview bridge injection (prevents OOM from huge upstream HTML). */
const PREVIEW_HTML_MAX_BYTES = 16 * 1024 * 1024;

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) =>
    ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '"' ? '&quot;' : '&#39;',
  );
}

function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function hasCookieToken(cookieHeader: string | undefined, expected: string): boolean {
  if (!cookieHeader) return false;
  const target = COOKIE + '=' + expected;
  let matched = false;
  for (const part of cookieHeader.split(/;\s*/)) {
    if (sameSecret(part, target)) matched = true;
  }
  return matched;
}

function errorPage(session: Session, status = 403, message = session.cookieMessage, detail?: string): Response {
  const headers = headersFor(session.parent, session.address);
  headers.set('content-type', 'text/html; charset=utf-8');
  const safeJson = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
  const trimmedDetail = detail?.trim().slice(0, 1024);
  const reported = trimmedDetail ? `${message}: ${trimmedDetail.replace(/[\r\n]+/g, ' ').slice(0, 300)}` : message;
  return new Response(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<style>:root{color-scheme:light dark}body{margin:0;padding:24px 20px;font:14px/1.6 system-ui,-apple-system,sans-serif;background:#fff;color:#111827}main{max-width:560px;overflow-wrap:anywhere}h1{margin:0 0 8px;font-size:16px;font-weight:600}pre{margin:12px 0 0;padding:12px;border-radius:8px;background:#f3f4f6;white-space:pre-wrap;overflow-wrap:anywhere;font:12px/1.5 ui-monospace,SFMono-Regular,monospace}@media(prefers-color-scheme:dark){body{background:#111827;color:#f3f4f6}pre{background:#1f2937}}</style>' +
      '<main><h1>' +
      escapeHtml(message) +
      '</h1>' +
      (trimmedDetail ? '<pre>' + escapeHtml(trimmedDetail) + '</pre>' : '') +
      '</main><script>(()=>{const relay=' +
      safeJson(session.parent) +
      ';addEventListener("message",e=>{if(e.source===parent&&e.origin===relay&&e.data==="relay-preview-reload")location.reload()});if(parent!==window)parent.postMessage({type:"relay-preview-error",message:' +
      safeJson(reported) +
      '},relay)})()</script>',
    { status, headers },
  );
}

export class AppPreviews {
  private sessions = new Map<string, Session>();
  private timer?: NodeJS.Timeout;
  private closed = false;

  constructor(
    private owner: string,
    private runtime = startPreviewRuntime,
    private now = Date.now,
    private container: (options: Parameters<typeof startContainerPreview>[0]) => Service = startContainerPreview,
  ) {}

  async start(
    conversation: string,
    target: PreviewTarget,
    address: URL,
    parent: string,
    signal: AbortSignal,
    live?: () => boolean,
    exists?: () => boolean,
    browser?: string,
    onProgress?: (progress: PreviewStartProgress) => void,
  ) {
    signal.throwIfAborted();
    const previous = [...this.sessions.values()].find((s) => s.conversation === conversation);
    if (previous) {
      // One the user just stopped may still be removing its containers: the new one waits for that.
      if (previous.closing) await previous.closing.catch(() => {});
      else if (!previous.service && !previous.retryCleanup) throw new HttpError(409, t().previewBusy);
      else await this.stop(conversation);
      if ([...this.sessions.values()].some((s) => s.conversation === conversation)) throw new HttpError(409, t().previewBusy);
    }
    signal.throwIfAborted();
    if (exists && !exists()) throw new HttpError(404, t().conversationNotFound);
    if (this.closed || this.sessions.size >= 4) throw new HttpError(429, t().previewBusy);
    const id = randomBytes(16).toString('hex');
    const session: Session = {
      conversation,
      address,
      parent,
      live,
      browser,
      ticket: randomBytes(32).toString('hex'),
      tabTickets: new Map(),
      tunnels: new Set(),
      cookie: randomBytes(32).toString('hex'),
      cookieMessage: t().previewCookie,
      failedMessage: t().previewServiceFailed,
      controller: new AbortController(),
      expires: this.now() + MAX_AGE,
      idle: this.now() + IDLE,
      pending: Promise.resolve(),
      requests: 0,
      target,
      pageSeen: false,
      phase: target.mode === 'container' ? 'building' : 'starting',
      logText: '',
      consoleErrors: [],
      readyWaiters: new Set(),
    };
    this.sessions.set(id, session);
    if (!this.timer) this.timer = setInterval(() => this.expire(), 60_000).unref();
    const cancel = () => session.controller.abort();
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    session.pending = (async () => {
      const lifetime = session.controller.signal;
      onProgress?.({ stage: 'snapshot', step: 'prepare' });
      // A workspace member installs and runs from its workspace root's copy, lockfile included.
      const workspace = target.npmRoot !== undefined ? workspaceIn(target.npmRoot, target.folder) : undefined;
      const files = await previewSnapshot(
        target.root,
        target.npmRoot ?? target.folder,
        target.mode,
        lifetime,
        target.isPrivate,
        target.entry,
        workspace ?? '',
      );
      session.digest = previewDigest(files, files.executables);
      session.partial = files.partial;
      lifetime.throwIfAborted();
      if (target.mode === 'static') {
        if (!files.has(target.entry)) throw new HttpError(404, t().previewTarget);
        onProgress?.({ stage: 'start', step: 'start' });
        session.service = { request: async (req) => previewFileResponse(files, req, target.entry), stop: async () => {} };
      } else if (target.mode === 'container') {
        // It answers at once: the build and its services report through the terminal.
        session.service = this.container({
          files,
          executables: files.executables,
          recipe: target.entry,
          signal: lifetime,
          owner: this.owner,
        });
        session.unsubscribe = session.service.terminal?.subscribe((event) => {
          if (event.type === 'page') {
            session.pageSeen = true;
            for (const wake of session.readyWaiters) wake();
          } else if (event.type === 'output') {
            const decoded = Buffer.from(event.data, 'base64').toString('utf8');
            session.logText = appendObservedLog(session.logText, decoded);
          } else if (event.type === 'phase') {
            session.phase = event.phase;
            if (event.code !== undefined) session.exitCode = event.code;
            if (event.error) session.phaseError = event.error.slice(0, 1000);
            if (event.phase === 'failed' || event.phase === 'exited') {
              session.pageSeen = false;
              for (const wake of session.readyWaiters) wake();
            }
          }
        });
      } else {
        try {
          session.service = await this.runtime({
            files,
            executables: files.executables,
            mode: target.mode,
            ...(target.npmRoot !== undefined && { workspace: workspaceIn(target.npmRoot, target.folder) }),
            ...(onProgress && { onProgress }),
            signal: lifetime,
            owner: this.owner,
          });
        } catch (error) {
          if (error instanceof PreviewCleanupError) session.retryCleanup = error.stop;
          throw error;
        }
      }
      lifetime.throwIfAborted();
      if (target.mode !== 'container') {
        session.pageSeen = true;
        session.phase = 'running';
        for (const wake of session.readyWaiters) wake();
      }
    })();
    try {
      await session.pending;
      if (exists && !exists()) throw new HttpError(404, t().conversationNotFound);
      return {
        id,
        url: new URL(OPEN + session.ticket, address).href,
        origin: address.origin,
        ...(session.service?.terminal ? { terminal: true } : {}),
        ...(session.partial ? { partial: true } : {}),
      };
    } catch (err) {
      await this.stop(conversation, id);
      if (signal.aborted || (err instanceof Error && err.name === 'AbortError')) throw new HttpError(409, t().stopped);
      if (err instanceof HttpError) throw err;
      throw new HttpError(503, (err instanceof Error && err.message.slice(0, 4096)) || t().previewFailed);
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }

  async stop(conversation: string, id?: string) {
    const found = [...this.sessions].filter(([key, s]) => s.conversation === conversation && (!id || key === id));
    await Promise.all(
      found.map(([key, s]) => {
        if (!s.closing) {
          s.controller.abort();
          for (const tunnel of s.tunnels) tunnel.destroy();
          s.tunnels.clear();
          s.unsubscribe?.();
          for (const wake of s.readyWaiters) wake();
          s.readyWaiters.clear();
          s.closing = s.pending
            .catch(() => {})
            .then(() => (s.service ? s.service.stop() : s.retryCleanup?.()))
            .then(() => {
              this.sessions.delete(key);
              if (!this.sessions.size) {
                clearInterval(this.timer);
                this.timer = undefined;
              }
            })
            .finally(() => {
              s.closing = undefined;
            });
        }
        return s.closing;
      }),
    );
  }

  /**
   * Waits until `conversation`'s active preview session serves its page (`pageSeen`) or finishes
   * unsuccessfully (`failed` / `exited` / aborted). Used by `preview_verify` so container previews
   * wait cleanly for their image build and startup without polling.
   */
  async waitForReady(
    conversation: string,
    signal: AbortSignal,
  ): Promise<{
    ready: boolean;
    status: Session['phase'] | 'closed';
    exitCode?: number;
    phaseError?: string;
    logs: string;
    snapshotVersion: string;
    previewId?: string;
  }> {
    const find = () => [...this.sessions.entries()].find(([, s]) => s.conversation === conversation && !s.closing);
    const entry = find();
    if (!entry) return { ready: false, status: 'closed', logs: '', snapshotVersion: 'none' };
    const [previewId, s] = entry;
    const snap = () => ({
      ready: s.pageSeen && s.phase !== 'failed' && s.phase !== 'exited' && !s.controller.signal.aborted && !s.closing,
      status: s.controller.signal.aborted || s.closing ? ('closed' as const) : s.phase,
      ...(s.exitCode !== undefined ? { exitCode: s.exitCode } : {}),
      ...(s.phaseError ? { phaseError: s.phaseError } : {}),
      logs: s.logText,
      snapshotVersion: s.digest ?? 'pending',
      previewId,
    });
    const settled = () =>
      s.pageSeen || s.phase === 'failed' || s.phase === 'exited' || s.controller.signal.aborted || Boolean(s.closing) || signal.aborted;
    if (settled()) return snap();
    await new Promise<void>((resolve) => {
      const done = () => {
        s.readyWaiters.delete(check);
        signal.removeEventListener('abort', done);
        s.controller.signal.removeEventListener('abort', done);
        resolve();
      };
      const check = () => {
        if (settled()) done();
      };
      s.readyWaiters.add(check);
      signal.addEventListener('abort', done, { once: true });
      s.controller.signal.addEventListener('abort', done, { once: true });
      if (settled()) done();
    });
    return snap();
  }

  /** Whether `conversation` currently has a live, active preview session. */
  hasSession(conversation: string): boolean {
    const now = this.now();
    for (const s of this.sessions.values()) {
      if (
        s.conversation === conversation &&
        !s.controller.signal.aborted &&
        !s.closing &&
        s.live?.() !== false &&
        Math.min(s.idle, s.expires) > now
      )
        return true;
    }
    return false;
  }

  /** Immediately stops all preview sessions (and active WebSocket tunnels) owned by a revoked browser session. */
  async revokeBrowser(browser: string): Promise<void> {
    const owned = [...this.sessions].filter(([, s]) => s.browser === browser);
    await Promise.allSettled(owned.map(([id, s]) => this.stop(s.conversation, id)));
  }

  /**
   * Records a browser-reported console or runtime error for an active preview session,
   * restricted to the browser session that started the preview.
   */
  recordConsoleError(conversation: string, id: string, message: string, browser?: string): boolean {
    const s = this.sessions.get(id);
    if (!s || s.conversation !== conversation || s.controller.signal.aborted || s.closing || s.live?.() === false)
      throw new HttpError(404, t().previewTarget);
    if (s.browser !== browser) throw new HttpError(403, t().previewOrigin);
    return pushConsoleError(s.consoleErrors, message);
  }

  /**
   * Read-only observation of `conversation`'s active preview session, bound strictly to `conversation`
   * (never returns or probes another conversation's preview). Optionally issues a read-only GET
   * health probe directly against the session's internal service at a sanitized relative path.
   */
  async observe(
    conversation: string,
    o: { path?: string; probe?: boolean; maxLogChars?: number; signal?: AbortSignal } = {},
  ): Promise<PreviewObservation | undefined> {
    const now = this.now();
    const found = [...this.sessions.entries()].find(
      ([, s]) =>
        s.conversation === conversation &&
        !s.controller.signal.aborted &&
        !s.closing &&
        s.live?.() !== false &&
        Math.min(s.idle, s.expires) > now,
    );
    if (!found) return undefined;
    const [previewId, s] = found;
    if (!previewObserveAllowed(s.conversation, conversation, 'read')) return undefined;
    const urlPath = sanitizePreviewProbePath(o.path);
    const maxLogs = Math.max(256, Math.min(8000, Math.floor(o.maxLogChars ?? 4000)));
    const logs = s.logText.length > maxLogs ? s.logText.slice(s.logText.length - maxLogs) : s.logText;
    const targetPath = [s.target.folder, s.target.entry].filter(Boolean).join('/') || s.target.entry;
    let probe: PreviewProbeResult | undefined;
    if (o.probe !== false && s.service && s.pageSeen && s.requests < PREVIEW_MAX_INFLIGHT) {
      s.requests++;
      try {
        const upstream = new URL(urlPath, 'http://preview.invalid');
        if (upstream.origin !== 'http://preview.invalid') {
          probe = { error: 'Invalid preview path' };
        } else {
          const timeout = AbortSignal.timeout(OBSERVE_PROBE_TIMEOUT_MS);
          const signal = o.signal
            ? AbortSignal.any([o.signal, s.controller.signal, timeout])
            : AbortSignal.any([s.controller.signal, timeout]);
          const res = await s.service.request(
            new Request(upstream, {
              method: 'GET',
              headers: { accept: 'text/html, application/json, text/plain;q=0.9, */*;q=0.1' },
              signal,
            }),
          );
          const contentType = res.headers.get('content-type') ?? undefined;
          let title: string | undefined;
          let bodySnippet: string | undefined;
          if (![204, 205, 304].includes(res.status) && isReadableContentType(contentType ?? '')) {
            const rawText = await readBoundedText(res, OBSERVE_PROBE_MAX_BYTES);
            if (contentType?.toLowerCase().includes('text/html')) title = extractHtmlTitle(rawText);
            const cleaned = rawText.trim();
            if (cleaned) bodySnippet = cleaned.slice(0, OBSERVE_PROBE_SNIPPET_CHARS);
          } else {
            void res.body?.cancel().catch(() => {});
          }
          probe = {
            httpStatus: res.status,
            ...(contentType ? { contentType } : {}),
            ...(title ? { title } : {}),
            ...(bodySnippet ? { bodySnippet } : {}),
          };
        }
      } catch (err) {
        probe = { error: (err instanceof Error ? err.message : String(err)).slice(0, 500) };
      } finally {
        s.requests--;
      }
    }
    return {
      active: true,
      previewId,
      snapshotVersion: s.digest ?? 'pending',
      mode: s.target.mode,
      targetPath,
      status: s.phase,
      ...(s.exitCode !== undefined ? { exitCode: s.exitCode } : {}),
      ...(s.phaseError ? { phaseError: s.phaseError } : {}),
      pageReady: s.pageSeen,
      urlPath,
      logs,
      consoleErrors: s.consoleErrors.slice(-30),
      ...(probe ? { probe } : {}),
    };
  }

  /**
   * A container preview's terminal, for the browser that started it. Using it keeps the preview
   * from expiring as idle, as loading its page does.
   */
  terminal(conversation: string, id: string, browser?: string): PreviewTerminal {
    const s = this.sessions.get(id);
    if (!s || s.conversation !== conversation || s.controller.signal.aborted || s.closing || s.live?.() === false || !s.service?.terminal)
      throw new HttpError(404, t().previewTarget);
    if (s.browser !== browser) throw new HttpError(403, t().previewOrigin);
    s.idle = this.now() + IDLE;
    return s.service.terminal;
  }

  /**
   * A single-use address, asked for by the browser that started it, to open its page in a tab of its own
   * (from the desktop app's window, a tab of the default browser), good for a minute: the frame's ticket
   * is spent, and a tab gets no cookie the frame was given.
   */
  tab(conversation: string, id: string, browser?: string): string {
    const s = this.sessions.get(id);
    if (!s || s.conversation !== conversation || s.controller.signal.aborted || s.closing || s.live?.() === false || !s.service)
      throw new HttpError(404, t().previewTarget);
    if (s.browser !== browser) throw new HttpError(403, t().previewOrigin);
    const now = this.now();
    for (const [token, until] of s.tabTickets) if (until <= now) s.tabTickets.delete(token);
    if (s.tabTickets.size >= TAB_TICKETS) throw new HttpError(429, t().previewBusy);
    const token = randomBytes(32).toString('hex');
    s.tabTickets.set(token, now + TAB_TICKET);
    s.idle = now + IDLE;
    return new URL(OPEN + token, s.address).href;
  }

  /**
   * The files a running preview was tried with, for publishing it: for the browser that started it,
   * once its page answered, taken again and refused when they changed since (`PUBLISH_CHANGED`).
   */
  async publishSource(conversation: string, id: string, browser: string | undefined, signal?: AbortSignal): Promise<PreviewForPublish> {
    const s = this.sessions.get(id);
    if (!s || s.conversation !== conversation || s.controller.signal.aborted || s.closing || s.live?.() === false || !s.service)
      throw new HttpError(404, t().previewTarget);
    if (s.browser !== browser) throw new HttpError(403, t().previewOrigin);
    if (!s.pageSeen) throw new HttpError(409, t().publish.notReady);
    s.idle = this.now() + IDLE;
    const { target } = s;
    const workspace = target.npmRoot !== undefined ? workspaceIn(target.npmRoot, target.folder) : undefined;
    const files = await previewSnapshot(
      target.root,
      target.npmRoot ?? target.folder,
      target.mode,
      signal,
      target.isPrivate,
      target.entry,
      workspace ?? '',
    );
    if (previewDigest(files, files.executables) !== s.digest) throw new HttpError(409, t().publish.changed, PUBLISH_CHANGED);
    return {
      conversationId: conversation,
      folder: join(target.root, target.folder),
      mode: target.mode,
      entry: target.entry,
      ...(target.npmRoot !== undefined && { workspace: workspaceIn(target.npmRoot, target.folder) }),
      files,
      executables: files.executables,
    };
  }

  /**
   * A WebSocket to the app (Streamlit's stream, Socket.IO, a dev server's reload), on the same terms
   * as its other requests: the browser holding the preview's cookie (or, on this computer, the one
   * that redeemed its ticket), from a page of the preview itself, whose origin browsers always send
   * with a WebSocket. Relay writes the app's handshake itself, with the WebSocket's own headers only
   * (no cookie, no origin), and gives back the app's answer with only its WebSocket headers; the
   * frames then pass through as they are until either side closes or the preview ends.
   */
  async upgrade(request: IncomingMessage, socket: Duplex, head: Buffer, host: string, loopbackPeer = false): Promise<void> {
    socket.on('error', () => {});
    const refuse = (status: number) => {
      if (!socket.destroyed)
        socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status] ?? ''}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    const s = [...this.sessions.values()].find((session) => session.address.host === host);
    if (!s || !s.service || s.controller.signal.aborted || s.closing || s.live?.() === false || Math.min(s.idle, s.expires) <= this.now())
      return refuse(404);
    const header = (name: string) => {
      const value = request.headers[name];
      return typeof value === 'string' ? value : undefined;
    };
    const path = request.url ?? '';
    if (
      request.method !== 'GET' ||
      header('upgrade')?.toLowerCase() !== 'websocket' ||
      !path.startsWith('/') ||
      path.length > 8192 ||
      /\s/.test(path)
    )
      return refuse(400);
    const site = header('sec-fetch-site');
    if (header('origin') !== s.address.origin || (site && site !== 'same-origin')) return refuse(403);
    const cookie = hasCookieToken(header('cookie'), s.cookie);
    // WebKit keeps no Secure cookie on plain-http `*.localhost`: there, after the ticket, the origin answers for it.
    const local = loopbackPeer && !s.ticket && s.address.hostname.endsWith('.localhost');
    if (!cookie && !local) return refuse(403);
    if (!s.service.tunnel) return refuse(501);
    let upstream: Duplex;
    try {
      upstream = await s.service.tunnel();
    } catch (error) {
      return refuse(error instanceof HttpError ? error.status : 502);
    }
    if (socket.destroyed || s.controller.signal.aborted) {
      upstream.destroy();
      return;
    }
    s.tunnels.add(upstream);
    const alive = () => {
      s.idle = this.now() + IDLE;
    };
    alive();
    const close = () => {
      s.tunnels.delete(upstream);
      upstream.destroy();
      socket.destroy();
    };
    upstream.on('error', close);
    upstream.on('close', close);
    socket.on('close', close);
    const lines = [`GET ${path} HTTP/1.1`, 'Host: localhost', 'Connection: Upgrade', 'Upgrade: websocket'];
    for (const name of ['sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol', 'sec-websocket-extensions']) {
      const value = header(name);
      if (value !== undefined && value.length <= 4096 && !/[\r\n]/.test(value)) lines.push(`${name}: ${value}`);
    }
    upstream.write(lines.join('\r\n') + '\r\n\r\n');
    if (head.length) upstream.write(head);
    // The app's answer: its status line, and its WebSocket headers only; then the frames as they come.
    let pending = Buffer.alloc(0);
    const answer = (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      const end = pending.indexOf('\r\n\r\n');
      if (end < 0) {
        if (pending.length > 16384) close();
        return;
      }
      upstream.off('data', answer);
      const [status = '', ...fields] = pending.subarray(0, end).toString('latin1').split('\r\n');
      if (!/^HTTP\/1\.1 101 /.test(status)) {
        const code = /^HTTP\/1\.[01] ([1-5]\d\d) /.exec(status)?.[1] ?? '502';
        refuse(Number(code));
        return close();
      }
      const kept = fields.filter((field) => /^(?:upgrade|connection|sec-websocket-(?:accept|protocol|extensions)):/i.test(field));
      socket.write([status, ...kept].join('\r\n') + '\r\n\r\n');
      const rest = pending.subarray(end + 4);
      if (rest.length) socket.write(rest);
      upstream.on('data', alive);
      socket.on('data', alive);
      upstream.pipe(socket);
      socket.pipe(upstream);
    };
    upstream.on('data', answer);
  }

  private expire() {
    for (const [id, s] of this.sessions)
      if (s.controller.signal.aborted || Math.min(s.idle, s.expires) <= this.now() || s.live?.() === false)
        void this.stop(s.conversation, id).catch((err) => console.error('[preview] cleanup:', err));
  }

  async close() {
    this.closed = true;
    const stopped = await Promise.allSettled([...this.sessions].map(([id, s]) => this.stop(s.conversation, id)));
    for (const result of stopped)
      if (result.status === 'rejected') console.error('[preview] retry cleanup at next startup:', result.reason);
  }

  /** Only the dedicated preview hostname ever enters this handler, before Relay's API or web routes. */
  async fetch(request: Request, host: string, loopbackPeer = false): Promise<Response> {
    const s = [...this.sessions.values()].find((session) => session.address.host === host);
    if (
      !s ||
      host !== s.address.host ||
      !s.service ||
      s.controller.signal.aborted ||
      s.live?.() === false ||
      Math.min(s.idle, s.expires) <= this.now()
    )
      return new Response(null, { status: 404 });
    const url = new URL(request.url);
    if (url.pathname.startsWith(OPEN)) {
      const token = url.pathname.slice(OPEN.length);
      const frame = Boolean(s.ticket) && sameSecret(token, s.ticket);
      const now = this.now();
      let matchedTab: string | undefined;
      for (const [k, until] of s.tabTickets) {
        if (until > now && sameSecret(token, k)) matchedTab = k;
      }
      if (request.method !== 'GET' || (!frame && !matchedTab)) return new Response(null, { status: 403 });
      if (frame) s.ticket = '';
      else s.tabTickets.delete(matchedTab!);
      const headers = headersFor(s.parent, s.address);
      headers.set('set-cookie', COOKIE + '=' + s.cookie + '; Path=/; HttpOnly; Secure; SameSite=None; Partitioned');
      headers.set('content-type', 'text/html; charset=utf-8');
      return new Response('<!doctype html><meta charset="utf-8"><script>location.replace("/")</script>', { headers });
    }
    const site = request.headers.get('sec-fetch-site');
    const cookie = hasCookieToken(request.headers.get('cookie') ?? undefined, s.cookie);
    // A navigation the user made in this browser, which no other site can make: Firefox reloading the
    // frame, or a reload or the address bar in the page's own tab (see `tab`).
    const userNavigation =
      cookie &&
      site === 'none' &&
      request.method === 'GET' &&
      request.headers.get('sec-fetch-mode') === 'navigate' &&
      ['iframe', 'document'].includes(request.headers.get('sec-fetch-dest') ?? '');
    if (site && site !== 'same-origin' && !userNavigation) return errorPage(s);
    // WebKit omits Secure cookies on plain HTTP *.localhost. The signed-in browser redeems its
    // ticket before it can use the unguessable hostname for same-origin requests over loopback.
    // Remote delivery requires the cookie. Both credentials terminate here.
    const local = loopbackPeer && !s.ticket && site === 'same-origin' && s.address.hostname.endsWith('.localhost');
    if (!cookie && !local) return errorPage(s);
    const origin = request.headers.get('origin');
    if ((origin && origin !== s.address.origin) || (!['GET', 'HEAD'].includes(request.method) && origin !== s.address.origin))
      return new Response(null, { status: 403 });
    if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return new Response(null, { status: 405 });
    if (s.requests >= PREVIEW_MAX_INFLIGHT) return new Response(null, { status: 429 });
    s.idle = this.now() + IDLE;
    s.requests++;
    try {
      // The app sees a fixed internal origin, its own URL and ordinary content headers only.
      const headers = new Headers();
      for (const name of ['accept', 'accept-language', 'content-type', 'range', 'if-none-match']) {
        const value = request.headers.get(name);
        if (value) headers.set(name, value);
      }
      const upstream = new URL('http://preview.invalid');
      upstream.pathname = url.pathname;
      upstream.search = url.search;
      const init: RequestInit & { duplex?: 'half' } = {
        method: request.method,
        headers,
        signal: AbortSignal.any([request.signal, s.controller.signal]),
      };
      if (request.body) {
        init.body = request.body;
        init.duplex = 'half';
      }
      const res = await s.service.request(new Request(upstream, init));
      const docNav = isDocumentNavigation(request);
      if (res.status >= 500 || (res.status >= 400 && docNav)) {
        pushConsoleError(s.consoleErrors, `HTTP ${res.status} on ${request.method} ${url.pathname}`);
      }
      const safe = headersFor(s.parent, s.address);
      for (const name of ['content-type', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
        const value = res.headers.get(name);
        if (value) safe.set(name, value);
      }
      const redirect = res.headers.get('location');
      if (redirect && res.status >= 300 && res.status < 400) {
        const next = new URL(redirect, upstream);
        // Build a full same-preview URL, including for paths that start with a double slash.
        if (next.origin !== upstream.origin) return new Response(null, { status: 403, headers: safe });
        next.protocol = s.address.protocol;
        next.host = s.address.host;
        safe.set('location', next.href);
      }
      const contentType = safe.get('content-type') ?? undefined;
      const mime = contentType?.split(';')[0]?.trim().toLowerCase();
      let body: BodyInit | null = res.body;
      if (request.method === 'HEAD' || [204, 205, 304].includes(res.status)) body = null;
      else if (mime === 'text/html' && res.status !== 206) {
        const html = await readBoundedText(res, PREVIEW_HTML_MAX_BYTES);
        const statusText = STATUS_CODES[res.status] ?? '';
        const httpError =
          res.status >= 400 && docNav ? `HTTP ${res.status}${statusText ? ' ' + statusText : ''} on ${url.pathname}` : undefined;
        if (httpError && shouldRenderPreviewErrorPage(res.status, docNav, contentType, html)) {
          return errorPage(s, res.status, httpError);
        }
        safe.set('content-type', 'text/html; charset=utf-8');
        const doctype = html.match(/^\s*<!doctype\s+html\s*>/i)?.[0] ?? '';
        body = doctype + bridge(s.parent, httpError) + html.slice(doctype.length);
      } else if (res.status >= 400 && docNav) {
        const statusText = STATUS_CODES[res.status] ?? '';
        const summary = `HTTP ${res.status}${statusText ? ' ' + statusText : ''} on ${url.pathname}`;
        const detail = isReadableContentType(contentType ?? '') ? await readBoundedText(res, 1024) : '';
        if (!detail) void res.body?.cancel().catch(() => {});
        return errorPage(s, res.status, summary, detail || undefined);
      }
      return new Response(body, { status: res.status, headers: safe });
    } catch {
      return request.headers.get('accept')?.includes('text/html')
        ? errorPage(s, 502, s.failedMessage)
        : new Response(null, { status: 502, headers: headersFor(s.parent, s.address) });
    } finally {
      s.requests--;
    }
  }
}
