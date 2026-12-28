import { isInlineImage, UI_LIMITS } from '../shared/types';
import { IFRAME_REGION_CAPTURE_JS } from '../shared/ui';

/*
 * Pure helpers for sandboxed HTML interactive canvases (`relay-html` fenced blocks and embedded
 * `![…](x.html)` files). Runs inside `<iframe sandbox="allow-scripts" srcdoc="…">` (opaque origin,
 * no `allow-same-origin`, no `allow-top-navigation`, no network).
 */

export const ANNOTATION_SCREENSHOT_MAX_BYTES = 1_500_000;
export const ANNOTATION_ATTACHMENT_PREFIX = 'point-and-ask-';

export interface WidgetThemeTokens {
  theme: 'light' | 'dark';
  bg: string;
  surface: string;
  border: string;
  text: string;
  muted: string;
  primary: string;
  primaryContrast: string;
  info: string;
  ok: string;
  warn: string;
  danger: string;
  font: string;
  mono: string;
}

export const WIDGET_CSP =
  "default-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; child-src 'none'; object-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:";

/** Element or rectangular region selected inside an artifact for member annotation (never auto-sends). */
export interface WidgetRegionSelection {
  mode: 'element' | 'region';
  selector?: string;
  tag?: string;
  text?: string;
  snippet?: string;
  elements?: string[];
  /** Current page pathname (for multi-page or SPA app previews). */
  pathname?: string;
  /** Validated PNG data URL of the selected region with its highlight frame. */
  screenshot?: string;
  /** Normalized 0–100 percentages relative to the viewport or image. */
  x: number;
  y: number;
  width: number;
  height: number;
  viewportWidth?: number;
  viewportHeight?: number;
}

/** Message sent from the widget iframe back to the host page over `postMessage`. */
export type WidgetBridgeMessage =
  | { type: 'relay-widget-height'; channel: string; height: number }
  | { type: 'relay-widget-prefill'; channel: string; text: string }
  | { type: 'relay-widget-propose'; channel: string; summary: string }
  | { type: 'relay-widget-error'; channel: string; message: string; kind: 'runtime' | 'csp' }
  | { type: 'relay-widget-select'; channel: string; selection: WidgetRegionSelection };

export const WIDGET_ERROR_MAX = 10;
export const WIDGET_ERROR_MAX_CHARS = 500;

export interface WidgetErrorItem {
  message: string;
  kind: 'runtime' | 'csp';
}

const cssVarBlock = (tokens: WidgetThemeTokens): string =>
  `:root[data-theme="${tokens.theme}"],:root{` +
  `--bg:${tokens.bg};--surface:${tokens.surface};--border:${tokens.border};` +
  `--text:${tokens.text};--muted:${tokens.muted};--primary:${tokens.primary};` +
  `--primary-contrast:${tokens.primaryContrast};--info:${tokens.info};--ok:${tokens.ok};` +
  `--warn:${tokens.warn};--danger:${tokens.danger};--font:${tokens.font};--mono:${tokens.mono};` +
  `color-scheme:${tokens.theme}}` +
  `body{margin:0;background:var(--bg);color:var(--text);font-family:var(--font)}`;

/**
 * Wraps raw agent HTML with an immutable zero-network `<meta http-equiv="Content-Security-Policy">`,
 * Harness Relay theme tokens, in-memory storage shim, height reporter, and `window.relay` bridge
 * (`prefill` and `proposeAnswer`, never auto-sending).
 *
 * Returns `undefined` when `rawHtml` exceeds `maxBytes`.
 */
export function prepareWidgetHtml(
  rawHtml: string,
  channelId: string,
  tokens: WidgetThemeTokens,
  maxBytes: number = UI_LIMITS.htmlFileBytes,
): string | undefined {
  if (!rawHtml.trim()) return undefined;
  if (new TextEncoder().encode(rawHtml).byteLength > maxBytes) return undefined;

  // Escape any closing script tags inside JSON payloads.
  const safeJson = (v: unknown) => JSON.stringify(v).replace(/<\/script/gi, '<\\/script');
  const injectedHead =
    `<meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${WIDGET_CSP}">` +
    `<style id="__relay_tokens">${cssVarBlock(tokens)}</style>` +
    `<script>(()=>{` +
    // Block WebRTC ICE/STUN/TURN exfiltration (not governed by CSP default-src) and prevent recovering
    // clean globals from about:blank subframes (including via window[0] / window.frames[0]).
    `for(const k of ['RTCPeerConnection','webkitRTCPeerConnection','mozRTCPeerConnection','RTCSessionDescription','RTCIceCandidate','RTCDataChannel'])try{Object.defineProperty(window,k,{value:undefined,writable:false,configurable:false})}catch{}` +
    `for(const P of [typeof HTMLIFrameElement!=='undefined'&&HTMLIFrameElement.prototype,typeof HTMLObjectElement!=='undefined'&&HTMLObjectElement.prototype]){if(!P)continue;for(const k of ['contentWindow','contentDocument'])try{Object.defineProperty(P,k,{get:()=>null,configurable:false})}catch{}}` +
    `try{const blockedTag=t=>/^(iframe|frame|object|embed)$/i.test(String(t??''));const origCE=Document.prototype.createElement;Document.prototype.createElement=function(t,o){if(blockedTag(t))throw new DOMException('Subframes are disabled in isolated widgets','SecurityError');return origCE.call(this,t,o)};const origCENS=Document.prototype.createElementNS;Document.prototype.createElementNS=function(ns,t,o){if(blockedTag(t))throw new DOMException('Subframes are disabled in isolated widgets','SecurityError');return origCENS.call(this,ns,t,o)}}catch{}` +
    `const CH=${safeJson(channelId)};` +
    `const MAX=${UI_LIMITS.prefillMaxChars};` +
    // In-memory storage shim so scripts using localStorage/sessionStorage in an opaque origin never throw.
    `const mem=()=>{const m=new Map();return{getItem:k=>m.has(String(k))?m.get(String(k)):null,setItem:(k,v)=>{m.set(String(k),String(v))},removeItem:k=>{m.delete(String(k))},clear:()=>{m.clear()},key:i=>[...m.keys()][i]??null,get length(){return m.size}}};` +
    `try{void window.localStorage}catch{try{Object.defineProperty(window,'localStorage',{value:mem()})}catch{}}` +
    `try{void window.sessionStorage}catch{try{Object.defineProperty(window,'sessionStorage',{value:mem()})}catch{}}` +
    `const apply=t=>{if(!t)return;const r=document.documentElement;r.dataset.theme=t.theme==='dark'?'dark':'light';` +
    `const s=r.style;const map={bg:'--bg',surface:'--surface',border:'--border',text:'--text',muted:'--muted',primary:'--primary',primaryContrast:'--primary-contrast',info:'--info',ok:'--ok',warn:'--warn',danger:'--danger',font:'--font',mono:'--mono'};` +
    `for(const k in map)if(typeof t[k]==='string')s.setProperty(map[k],t[k]);s.colorScheme=r.dataset.theme};` +
    `window.addEventListener('message',e=>{if(!e.data||e.data.channel!==CH)return;if(e.data.type==='relay-widget-theme')apply(e.data.tokens);else if(e.data.type==='relay-widget-annotate')setAnnot(Boolean(e.data.active),Boolean(e.data.clear))});` +
    `const post=msg=>{try{parent.postMessage(msg,'*')}catch{}};` +
    `const clip=s=>String(s??'').trim().slice(0,MAX);` +
    `window.relay=Object.freeze({` +
    `prefill:text=>{const t=clip(text);if(t)post({type:'relay-widget-prefill',channel:CH,text:t})},` +
    `send:text=>{const t=clip(text);if(t)post({type:'relay-widget-prefill',channel:CH,text:t})},` +
    `proposeAnswer:summary=>{const t=clip(summary);if(t)post({type:'relay-widget-propose',channel:CH,summary:t})}` +
    `});` +
    // Host-toggled element / region picker for tagging Relay members (never auto-sends).
    `let annotOn=false,annotBox=null,annotDrag=null,dragStart=null,suppressClick=0,annotSeq=0;` +
    IFRAME_REGION_CAPTURE_JS +
    `const mkOverlay=id=>{const el=document.createElement('div');el.id=id;el.style.cssText='position:fixed;pointer-events:none;z-index:2147483647;border:2px solid var(--info,#2563eb);background:rgba(37,99,235,0.12);border-radius:4px;display:none;box-sizing:border-box';document.documentElement.appendChild(el);return el};` +
    `const boxRect=(el,r)=>{el.style.display='block';el.style.left=r.left+'px';el.style.top=r.top+'px';el.style.width=Math.max(2,r.width)+'px';el.style.height=Math.max(2,r.height)+'px'};` +
    `const cssPath=el=>{const parts=[];let cur=el;for(let d=0;cur&&cur.nodeType===1&&d<5;d++){let s=cur.tagName.toLowerCase();if(cur.id){s+='#'+cur.id.slice(0,40);parts.unshift(s);break}if(cur.classList&&cur.classList.length){s+='.'+[...cur.classList].slice(0,2).map(c=>c.slice(0,30)).join('.')}parts.unshift(s);cur=cur.parentElement}return parts.join(' > ').slice(0,200)};` +
    `const pct=(n,den)=>den>0?Math.max(0,Math.min(100,Math.round((n/den)*1000)/10)):0;` +
    `const clearAnnot=()=>{annotSeq++;dragStart=null;if(annotBox)annotBox.style.display='none';if(annotDrag)annotDrag.style.display='none'};` +
    `const setAnnot=(on,clear)=>{annotOn=on;if(clear||!on)clearAnnot();document.documentElement.style.cursor=on?'crosshair':'';if(on){if(!annotBox||!annotBox.isConnected)annotBox=mkOverlay('__relay_annot_box');if(!annotDrag||!annotDrag.isConnected)annotDrag=mkOverlay('__relay_annot_drag')}};` +
    `const pickTarget=(x,y)=>{const el=document.elementFromPoint(x,y);if(!el||el===annotBox||el===annotDrag||el===document.documentElement)return null;return el};` +
    `const emitSelect=(payload,l,t,w,h)=>{const seq=++annotSeq;captureRegion(l,t,w,h,shot=>{if(!annotOn||seq!==annotSeq)return;post({type:'relay-widget-select',channel:CH,selection:shot?Object.assign({},payload,{screenshot:shot}):payload})})};` +
    `window.addEventListener('pointermove',e=>{if(!annotOn)return;if(dragStart){const l=Math.min(dragStart.x,e.clientX),t=Math.min(dragStart.y,e.clientY),w=Math.abs(e.clientX-dragStart.x),h=Math.abs(e.clientY-dragStart.y);if(w>=8||h>=8){if(annotBox)annotBox.style.display='none';if(annotDrag)boxRect(annotDrag,{left:l,top:t,width:w,height:h});return}}const el=pickTarget(e.clientX,e.clientY);if(el&&annotBox)boxRect(annotBox,el.getBoundingClientRect())},true);` +
    `window.addEventListener('pointerdown',e=>{if(!annotOn||e.button!==0)return;e.preventDefault();e.stopPropagation();clearAnnot();dragStart={x:e.clientX,y:e.clientY,el:pickTarget(e.clientX,e.clientY)}},true);` +
    `window.addEventListener('pointerup',e=>{if(!annotOn||!dragStart)return;e.preventDefault();e.stopPropagation();suppressClick=Date.now()+400;const st=dragStart;dragStart=null;const vw=Math.max(1,window.innerWidth||1),vh=Math.max(1,window.innerHeight||1);const l=Math.min(st.x,e.clientX),t=Math.min(st.y,e.clientY),w=Math.abs(e.clientX-st.x),h=Math.abs(e.clientY-st.y);if(w>=10&&h>=10){const els=[];try{for(const node of document.querySelectorAll('h1,h2,h3,h4,p,button,a,input,select,textarea,label,canvas,svg,table,section,li')){if(els.length>=5)break;const r=node.getBoundingClientRect();if(r.width<=0||r.height<=0)continue;if(r.right>=l&&r.left<=l+w&&r.bottom>=t&&r.top<=t+h){const txt=(node.innerText||node.getAttribute('aria-label')||'').replace(/\\s+/g,' ').trim().slice(0,50);els.push(cssPath(node)+(txt?' ("'+txt+'")':''))}}}catch{}emitSelect({mode:'region',x:pct(l,vw),y:pct(t,vh),width:pct(w,vw),height:pct(h,vh),viewportWidth:vw,viewportHeight:vh,elements:els},l,t,w,h);return}const el=st.el||pickTarget(e.clientX,e.clientY);if(!el)return;const r=el.getBoundingClientRect();if(annotBox)boxRect(annotBox,r);if(annotDrag)annotDrag.style.display='none';const txt=(el.innerText||el.getAttribute('aria-label')||'').replace(/\\s+/g,' ').trim().slice(0,160);const snip=(el.outerHTML||'').replace(/\\s+/g,' ').trim().slice(0,300);emitSelect({mode:'element',selector:cssPath(el),tag:el.tagName.toLowerCase(),text:txt||undefined,snippet:snip||undefined,x:pct(r.left,vw),y:pct(r.top,vh),width:pct(r.width,vw),height:pct(r.height,vh),viewportWidth:vw,viewportHeight:vh},r.left,r.top,r.width,r.height)},true);` +
    `window.addEventListener('click',e=>{if(annotOn||Date.now()<suppressClick){e.preventDefault();e.stopPropagation()}},true);` +
    `let lastH=0;const report=()=>{const h=Math.ceil(Math.max(document.documentElement?.scrollHeight||0,document.body?.scrollHeight||0));if(h>0&&Math.abs(h-lastH)>2){lastH=h;post({type:'relay-widget-height',channel:CH,height:h})}};` +
    // Bounded runtime, unhandled rejection, console.error, and CSP violation reporting (never auto-sends).
    `const seenErr=new Set();const sendErr=(msg,kind)=>{const text=String(msg??'').replace(/\\s+/g,' ').trim().slice(0,${WIDGET_ERROR_MAX_CHARS});if(!text||seenErr.size>=${WIDGET_ERROR_MAX}||seenErr.has(text))return;seenErr.add(text);post({type:'relay-widget-error',channel:CH,message:text,kind:kind==='csp'?'csp':'runtime'})};` +
    `window.addEventListener('error',e=>{const loc=e.lineno?' (line '+e.lineno+(e.colno?':'+e.colno:'')+')':'';const errObj=e.error&&typeof e.error==='object'&&'message'in e.error?(e.error.name?e.error.name+': ':'')+e.error.message:'';sendErr((errObj||e.message||'Script error')+loc,'runtime')});` +
    `window.addEventListener('unhandledrejection',e=>{const r=e.reason;const m=r&&typeof r==='object'&&'message'in r?r.message:r;sendErr('Unhandled rejection: '+(m||'Unknown error'),'runtime')});` +
    `document.addEventListener('securitypolicyviolation',e=>{const dir=e.effectiveDirective||e.violatedDirective||'policy';const uri=e.blockedURI&&e.blockedURI!=='inline'&&e.blockedURI!=='eval'?' ('+e.blockedURI+')':'';sendErr('Blocked by offline isolation ['+dir+']'+uri,'csp')});` +
    `try{const origErr=console.error;if(typeof origErr==='function'){console.error=function(...args){try{const s=args.map(a=>{if(a instanceof Error)return a.message;if(typeof a==='string')return a;try{return JSON.stringify(a)}catch{return String(a)}}).join(' ');if(s)sendErr(s,'runtime')}catch{}return origErr.apply(this,args)}}}catch{}` +
    `window.addEventListener('DOMContentLoaded',()=>{report();if(typeof ResizeObserver!=='undefined'&&document.body){new ResizeObserver(report).observe(document.body)}});` +
    `window.addEventListener('load',report);` +
    `})()</script>`;

  // Strip any meta refresh redirects using a quoted-attribute-aware tag scan and numeric HTML-entity
  // decoding so attributes like `<meta title=">" http-equiv="&#114;efresh" ...>` cannot evade the filter.
  const decodeNumericEntities = (s: string) =>
    s
      .replace(/&#x([0-9a-f]+);?/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16) || 0))
      .replace(/&#(\d+);?/g, (_, d: string) => String.fromCodePoint(parseInt(d, 10) || 0));
  const sanitized = rawHtml
    .replace(/^\uFEFF/, '')
    .trim()
    .replace(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi, (tag) =>
      /\bhttp-equiv\s*=\s*(?:"[^"]*refresh[^"]*"|'[^']*refresh[^']*'|[^\s>]*refresh[^\s>]*)/i.test(decodeNumericEntities(tag)) ? '' : tag,
    );

  // Anchor document-start prefix strictly at index 0 with a strict attribute grammar forbidding `<`, `>`,
  // and unclosed quotes so markup like `<head title='>'>` cannot swallow the injected CSP `<meta>` into
  // an attribute value. Any non-conforming prefix falls through to the fresh `<!doctype html><html><head>` wrapper.
  const SAFE_ATTRS = '(?:\\s+[a-zA-Z_:][\\w:.-]*(?:\\s*=\\s*(?:"[^"<>]*"|\'[^\'<>]*\'|[^\\s"\'=<>`]+))?)*\\s*';
  const SAFE_DOCTYPE = '<!doctype\\s+html(?:\\s+[^<>\'"]*)?>';
  const headPrefix = new RegExp(`^(?:${SAFE_DOCTYPE}\\s*)?(?:<html${SAFE_ATTRS}>\\s*)?<head${SAFE_ATTRS}>`, 'i').exec(sanitized);
  if (headPrefix) {
    const idx = headPrefix[0].length;
    return `${sanitized.slice(0, idx)}${injectedHead}${sanitized.slice(idx)}`;
  }
  const htmlPrefix = new RegExp(`^(?:${SAFE_DOCTYPE}\\s*)?<html${SAFE_ATTRS}>`, 'i').exec(sanitized);
  if (htmlPrefix) {
    const idx = htmlPrefix[0].length;
    return `${sanitized.slice(0, idx)}<head>${injectedHead}</head>${sanitized.slice(idx)}`;
  }
  const doctype = new RegExp(`^${SAFE_DOCTYPE}`, 'i').exec(sanitized);
  if (doctype) {
    const rest = sanitized.slice(doctype[0].length);
    return `${doctype[0]}<html><head>${injectedHead}</head><body>${rest}</body></html>`;
  }
  return `<!doctype html><html><head>${injectedHead}</head><body>${sanitized}</body></html>`;
}

const PNG_DATA_URL_RE = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/;

/** Validates a PNG data URL captured from an iframe or canvas for Point & ask (strict MIME + byte cap). */
export function parseAnnotationScreenshot(raw: unknown, maxBytes: number = ANNOTATION_SCREENSHOT_MAX_BYTES): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  const match = PNG_DATA_URL_RE.exec(trimmed);
  if (!match) return undefined;
  const b64 = match[1]!;
  if (b64.length < 16 || b64.length % 4 !== 0) return undefined;
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  const bytes = Math.floor((b64.length * 3) / 4) - padding;
  if (bytes <= 0 || bytes > maxBytes) return undefined;
  return trimmed;
}

/** Validates and bounds an untrusted element/region selection payload from an iframe bridge. */
export function parseRegionSelection(raw: unknown): WidgetRegionSelection | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const s = raw as Record<string, unknown>;
  const mode = s.mode === 'element' || s.mode === 'region' ? s.mode : undefined;
  const clampPct = (v: unknown) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v * 10) / 10)) : undefined;
  const x = clampPct(s.x);
  const y = clampPct(s.y);
  const width = clampPct(s.width);
  const height = clampPct(s.height);
  if (!mode || x === undefined || y === undefined || width === undefined || height === undefined) return undefined;
  const strClip = (v: unknown, max: number) =>
    typeof v === 'string' && v.trim()
      ? v
          .replace(/[\x00-\x1f\x7f]+/g, ' ')
          .trim()
          .slice(0, max)
      : undefined;
  const posInt = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(10_000, Math.round(v)) : undefined);
  const elements = Array.isArray(s.elements)
    ? s.elements
        .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
        .slice(0, 5)
        .map((item) =>
          item
            .replace(/[\x00-\x1f\x7f]+/g, ' ')
            .trim()
            .slice(0, 140),
        )
    : undefined;
  const selector = strClip(s.selector, 200);
  const tag = strClip(s.tag, 40);
  const text = strClip(s.text, 160);
  const snippet = strClip(s.snippet, 300);
  const pathname = strClip(s.pathname, 200);
  const screenshot = parseAnnotationScreenshot(s.screenshot);
  const viewportWidth = posInt(s.viewportWidth);
  const viewportHeight = posInt(s.viewportHeight);
  return {
    mode,
    ...(selector ? { selector } : {}),
    ...(tag ? { tag } : {}),
    ...(text ? { text } : {}),
    ...(snippet ? { snippet } : {}),
    ...(elements?.length ? { elements } : {}),
    ...(pathname ? { pathname } : {}),
    ...(screenshot ? { screenshot } : {}),
    x,
    y,
    width,
    height,
    ...(viewportWidth ? { viewportWidth } : {}),
    ...(viewportHeight ? { viewportHeight } : {}),
  };
}

/** Validates an incoming `postMessage` payload from a mounted widget iframe. */
export function parseWidgetBridgeMessage(data: unknown, expectedChannel: string): WidgetBridgeMessage | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const d = data as Record<string, unknown>;
  if (d.channel !== expectedChannel) return undefined;
  if (d.type === 'relay-widget-height' && typeof d.height === 'number' && Number.isFinite(d.height) && d.height > 0) {
    return { type: 'relay-widget-height', channel: expectedChannel, height: Math.min(2000, Math.max(80, Math.round(d.height))) };
  }
  if (d.type === 'relay-widget-prefill' && typeof d.text === 'string' && d.text.trim()) {
    return { type: 'relay-widget-prefill', channel: expectedChannel, text: d.text.trim().slice(0, UI_LIMITS.prefillMaxChars) };
  }
  if (d.type === 'relay-widget-propose' && typeof d.summary === 'string' && d.summary.trim()) {
    return { type: 'relay-widget-propose', channel: expectedChannel, summary: d.summary.trim().slice(0, UI_LIMITS.prefillMaxChars) };
  }
  if (d.type === 'relay-widget-error' && typeof d.message === 'string' && d.message.trim()) {
    const kind = d.kind === 'csp' ? 'csp' : 'runtime';
    return {
      type: 'relay-widget-error',
      channel: expectedChannel,
      message: d.message.trim().slice(0, WIDGET_ERROR_MAX_CHARS),
      kind,
    };
  }
  if (d.type === 'relay-widget-select') {
    const selection = parseRegionSelection(d.selection);
    if (selection) return { type: 'relay-widget-select', channel: expectedChannel, selection };
  }
  return undefined;
}

const escapeXmlText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const indentCodeBlock = (s: string) =>
  escapeXmlText(s)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => '    ' + line)
    .join('\n');

const mentionPrefix = (members: readonly string[]): string => {
  const unique = [...new Set(members.map((m) => m.trim().replace(/^@+/, '')).filter(Boolean))];
  return unique.length ? unique.map((m) => `@${m}`).join(' ') + ' ' : '';
};

/**
 * Formats a user-selected artifact region/element and optional note into a safe message tagging
 * the chosen Harness Relay members. All untrusted artifact metadata and DOM data go inside the
 * 4-space indented code block (with bare wrapper tags) so `@mentions` inside an artifact can never
 * hijack Markdown mention routing.
 */
export function artifactAnnotationDraft(o: {
  title: string;
  version: number;
  kind: 'html' | 'svg' | 'mermaid';
  artifactId?: string;
  selection: WidgetRegionSelection;
  note: string;
  members: readonly string[];
  defaultPrompt: string;
}): string {
  const s = o.selection;
  const x2 = Math.min(100, Math.round((s.x + s.width) * 10) / 10);
  const y2 = Math.min(100, Math.round((s.y + s.height) * 10) / 10);
  const details: string[] = [`Title: ${o.title}`, ...(o.artifactId ? [`ID: ${o.artifactId}`] : []), `Version: v${o.version} (${o.kind})`];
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
  const header = `${mentionPrefix(o.members)}${instruction}`;
  return `${header}\n<artifact_annotation>\n\n${indentCodeBlock(details.join('\n'))}\n\n</artifact_annotation>`;
}

/**
 * Formats a user's manual edit of an artifact into a safe message tagging the chosen Harness Relay
 * members so the team can continue from the user's edited version. All untrusted metadata and code
 * stay inside the 4-space indented code block so `@mentions` inside it can never hijack routing.
 */
export function artifactEditDraft(o: {
  title: string;
  version: number;
  kind: 'html' | 'svg' | 'mermaid';
  artifactId?: string;
  edited: string;
  note?: string;
  members: readonly string[];
  heading: string;
}): string {
  const maxChars = 12_000;
  const body = o.edited.length > maxChars ? `${o.edited.slice(0, maxChars)}\n... (truncated, ${o.edited.length} chars total)` : o.edited;
  const lead = o.note?.trim() || o.heading;
  const meta = [`Title: ${o.title}`, ...(o.artifactId ? [`ID: ${o.artifactId}`] : []), `Version: v${o.version} (${o.kind})`].join('\n');
  return `${mentionPrefix(o.members)}${lead}\n<artifact_edit>\n\n${indentCodeBlock(`${meta}\n\n${body}`)}\n\n</artifact_edit>`;
}

/** Appends a unique widget error up to `WIDGET_ERROR_MAX`. */
export function recordWidgetError(problems: readonly WidgetErrorItem[], error: WidgetErrorItem): WidgetErrorItem[] {
  if (problems.length >= WIDGET_ERROR_MAX || problems.some((p) => p.message === error.message)) return [...problems];
  return [...problems, error];
}

/**
 * Formats captured canvas errors into a safe composer draft for the authoring member (never auto-sent).
 * Escapes tags and indents as Markdown code so `@mentions` inside diagnostics cannot address other members.
 */
export function widgetErrorDraft(heading: string, title: string, issues: readonly WidgetErrorItem[], agentName?: string): string {
  const output = [title, ...issues.map((i) => i.message)].join('\n').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const lines = output
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => '    ' + line)
    .join('\n');
  return `${agentName ? '@' + agentName + ' ' : ''}${heading}\n<canvas_errors>\n\n${lines}\n\n</canvas_errors>`;
}

/** Cross-platform safe filename for downloading an artifact (`title` + `.ext`). */
export function artifactFilename(title: string, ext: string): string {
  const cleanExt = ext.replace(/^\.+/, '').toLowerCase() || 'txt';
  const base = title
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 64);
  return `${base || 'interactive-view'}.${cleanExt}`;
}

/**
 * Converts a validated Point & ask PNG data URL into a ready-to-send attachment payload.
 * Returns `undefined` if the data URL is missing, invalid, or exceeds the size cap.
 */
export function annotationScreenshotUpload(
  dataUrl: string | undefined,
  now: Date = new Date(),
): { name: string; mimeType: 'image/png'; data: string } | undefined {
  const clean = parseAnnotationScreenshot(dataUrl);
  if (!clean) return undefined;
  const comma = clean.indexOf(',');
  if (comma < 0) return undefined;
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return {
    name: `${ANNOTATION_ATTACHMENT_PREFIX}${stamp}.png`,
    mimeType: 'image/png',
    data: clean.slice(comma + 1),
  };
}

/**
 * Decides whether pressing Escape while Point & ask is active exits annotation mode (`exit`)
 * or yields (`ignore`) to IME composition, an open dialog above the panel (e.g. voice setup),
 * or an active voice recording (`dialogsHeld() > 0`).
 *
 * Mirrors `annotate_escape_exits` in `bend/generative_ui.bend`.
 */
export function annotateEscapeAction(o: { isComposing: boolean; dialogsAbove: boolean; voiceRecording: boolean }): 'ignore' | 'exit' {
  return o.isComposing || o.dialogsAbove || o.voiceRecording ? 'ignore' : 'exit';
}

export interface ParsedAnnotationMessage {
  kind: 'artifact' | 'preview';
  question: string;
  details: string;
  title?: string;
  version?: string;
  folder?: string;
  entry?: string;
  page?: string;
  target?: string;
  area?: string;
  elements?: string;
  snippet?: string;
}

const unescapeXmlText = (s: string) => s.replace(/&(lt|gt|amp);/g, (_, m: string) => (m === 'lt' ? '<' : m === 'gt' ? '>' : '&'));

/**
 * Parses a submitted Point & ask user message (`artifactAnnotationDraft` or `previewAnnotationDraft`)
 * into the user's question and structured selection metadata so the chat stream renders a clean
 * question + selected-region screenshot card while keeping the raw message format for agents.
 */
export function parseAnnotationMessage(text: string): ParsedAnnotationMessage | undefined {
  const trimmed = text.trimEnd();
  let kind: 'artifact' | 'preview';
  let openTag: string;
  let closeTag: string;
  if (trimmed.endsWith('</artifact_annotation>')) {
    kind = 'artifact';
    openTag = '\n<artifact_annotation>\n\n';
    closeTag = '\n\n</artifact_annotation>';
  } else if (trimmed.endsWith('</preview_annotation>')) {
    kind = 'preview';
    openTag = '\n<preview_annotation>\n\n';
    closeTag = '\n\n</preview_annotation>';
  } else {
    return undefined;
  }
  const openIdx = trimmed.lastIndexOf(openTag);
  const closeIdx = trimmed.length - closeTag.length;
  if (openIdx < 0 || closeIdx < openIdx + openTag.length || trimmed.slice(closeIdx) !== closeTag) return undefined;
  const question = trimmed.slice(0, openIdx).trim();
  const rawBody = trimmed.slice(openIdx + openTag.length, closeIdx);
  if (!rawBody.trim()) return undefined;
  const lines = rawBody.split('\n').map((line) => unescapeXmlText(line.startsWith('    ') ? line.slice(4) : line));
  const details = lines.join('\n').trim();
  if (!details) return undefined;

  const meta: Partial<ParsedAnnotationMessage> = {};
  for (const line of lines) {
    const colon = line.indexOf(': ');
    if (colon <= 0) continue;
    const key = line.slice(0, colon);
    const val = line.slice(colon + 2).trim();
    if (!val) continue;
    if (key === 'Title' && !meta.title) meta.title = val;
    else if (key === 'Version' && !meta.version) meta.version = val;
    else if (key === 'Folder' && !meta.folder) meta.folder = val;
    else if (key === 'Entry' && !meta.entry) meta.entry = val;
    else if (key === 'Page' && !meta.page) meta.page = val;
    else if (key === 'Target' && !meta.target) meta.target = val;
    else if (key === 'Area' && !meta.area) meta.area = val;
    else if (key === 'Elements in region' && !meta.elements) meta.elements = val;
    else if (key === 'Snippet' && !meta.snippet) meta.snippet = val;
  }
  return { kind, question, details, ...meta };
}

/**
 * Separates a Point & ask screenshot attachment (`point-and-ask-*.png`) from other user attachments
 * so the chat bubble renders it inline inside the Point & ask UI card without duplicating it above.
 */
export function splitAnnotationAttachments<T extends { id: string; name: string; mimeType: string }>(
  attachments: readonly T[],
  isAnnotation: boolean,
): { screenshot?: T; rest: T[] } {
  if (!isAnnotation) return { rest: [...attachments] };
  let screenshot: T | undefined;
  const rest: T[] = [];
  for (const item of attachments) {
    if (!screenshot && isInlineImage(item.mimeType) && item.name.toLowerCase().startsWith(ANNOTATION_ATTACHMENT_PREFIX)) {
      screenshot = item;
    } else {
      rest.push(item);
    }
  }
  return { ...(screenshot ? { screenshot } : {}), rest };
}
