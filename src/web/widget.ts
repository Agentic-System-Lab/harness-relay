import { UI_LIMITS } from '../shared/types';

/*
 * Pure helpers for sandboxed HTML interactive canvases (`relay-html` fenced blocks and embedded
 * `![…](x.html)` files). Runs inside `<iframe sandbox="allow-scripts" srcdoc="…">` (opaque origin,
 * no `allow-same-origin`, no `allow-top-navigation`, no network).
 */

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
  "default-src 'none'; base-uri 'none'; form-action 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:";

/** Message sent from the widget iframe back to the host page over `postMessage`. */
export type WidgetBridgeMessage =
  | { type: 'relay-widget-height'; channel: string; height: number }
  | { type: 'relay-widget-prefill'; channel: string; text: string }
  | { type: 'relay-widget-propose'; channel: string; summary: string };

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
    `const CH=${safeJson(channelId)};` +
    `const MAX=${UI_LIMITS.prefillMaxChars};` +
    // In-memory storage shim so scripts using localStorage/sessionStorage in an opaque origin never throw.
    `const mem=()=>{const m=new Map();return{getItem:k=>m.has(String(k))?m.get(String(k)):null,setItem:(k,v)=>{m.set(String(k),String(v))},removeItem:k=>{m.delete(String(k))},clear:()=>{m.clear()},key:i=>[...m.keys()][i]??null,get length(){return m.size}}};` +
    `try{void window.localStorage}catch{try{Object.defineProperty(window,'localStorage',{value:mem()})}catch{}}` +
    `try{void window.sessionStorage}catch{try{Object.defineProperty(window,'sessionStorage',{value:mem()})}catch{}}` +
    `const apply=t=>{if(!t)return;const r=document.documentElement;r.dataset.theme=t.theme==='dark'?'dark':'light';` +
    `const s=r.style;const map={bg:'--bg',surface:'--surface',border:'--border',text:'--text',muted:'--muted',primary:'--primary',primaryContrast:'--primary-contrast',info:'--info',ok:'--ok',warn:'--warn',danger:'--danger',font:'--font',mono:'--mono'};` +
    `for(const k in map)if(typeof t[k]==='string')s.setProperty(map[k],t[k]);s.colorScheme=r.dataset.theme};` +
    `window.addEventListener('message',e=>{if(e.data&&e.data.type==='relay-widget-theme'&&e.data.channel===CH)apply(e.data.tokens)});` +
    `const post=msg=>{try{parent.postMessage(msg,'*')}catch{}};` +
    `const clip=s=>String(s??'').trim().slice(0,MAX);` +
    `window.relay=Object.freeze({` +
    `prefill:text=>{const t=clip(text);if(t)post({type:'relay-widget-prefill',channel:CH,text:t})},` +
    `send:text=>{const t=clip(text);if(t)post({type:'relay-widget-prefill',channel:CH,text:t})},` +
    `proposeAnswer:summary=>{const t=clip(summary);if(t)post({type:'relay-widget-propose',channel:CH,summary:t})}` +
    `});` +
    `let lastH=0;const report=()=>{const h=Math.ceil(Math.max(document.documentElement?.scrollHeight||0,document.body?.scrollHeight||0));if(h>0&&Math.abs(h-lastH)>2){lastH=h;post({type:'relay-widget-height',channel:CH,height:h})}};` +
    `window.addEventListener('DOMContentLoaded',()=>{report();if(typeof ResizeObserver!=='undefined'&&document.body){new ResizeObserver(report).observe(document.body)}});` +
    `window.addEventListener('load',report);` +
    `})()</script>`;

  // Strip any meta refresh redirects so untrusted markup cannot redirect the iframe.
  const sanitized = rawHtml
    .replace(/^\uFEFF/, '')
    .trim()
    .replace(/<meta\b[^>]*http-equiv\s*=\s*(?:"refresh"|'refresh'|refresh)[^>]*>/gi, '');

  // Anchor document-start prefix strictly at index 0 (no comments or tags allowed before CSP)
  // so comments like `<!-- <head> -->` or strings inside `<script>` can NEVER bypass CSP injection.
  const headPrefix = /^(?:<!doctype\s+html[^>]*>\s*)?(?:<html(?:\s[^>]*)?>\s*)?<head(?:\s[^>]*)?>/i.exec(sanitized);
  if (headPrefix) {
    const idx = headPrefix[0].length;
    return `${sanitized.slice(0, idx)}${injectedHead}${sanitized.slice(idx)}`;
  }
  const htmlPrefix = /^(?:<!doctype\s+html[^>]*>\s*)?<html(?:\s[^>]*)?>/i.exec(sanitized);
  if (htmlPrefix) {
    const idx = htmlPrefix[0].length;
    return `${sanitized.slice(0, idx)}<head>${injectedHead}</head>${sanitized.slice(idx)}`;
  }
  const doctype = /^<!doctype\s+html[^>]*>/i.exec(sanitized);
  if (doctype) {
    const rest = sanitized.slice(doctype[0].length);
    return `${doctype[0]}<html><head>${injectedHead}</head><body>${rest}</body></html>`;
  }
  return `<!doctype html><html><head>${injectedHead}</head><body>${sanitized}</body></html>`;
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
  return undefined;
}
