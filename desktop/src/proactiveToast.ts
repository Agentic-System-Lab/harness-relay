/**
 * Phase 2 floating companion notification card for Labs Proactive (`desktop/src/proactiveToast.ts`).
 *
 * Follows the same zero-Node, sandboxed `data:` page pattern as `desktop/src/displayPicker.ts`:
 * - `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `focusable: false`
 * - Strict CSP (`default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'`)
 * - All untrusted screen-derived strings injected via `safeJson()` (`textContent` only, never `innerHTML`)
 * - Blocks navigation and popups; communicates actions back via `page-title-updated`
 * - Hover-to-hold pauses auto-dismiss and records `dwellMs` for implicit feedback calibration
 */

import type { ProactiveToastPayload } from '../../src/shared/types';

export interface ProactiveToastLabels {
  badge: string;
  copy: string;
  delegate: string;
  dismiss: string;
  notHelpful: string;
}

export interface ProactiveToastDecision {
  itemId: string;
  feedback: 'copy' | 'delegate' | 'dismiss' | 'quick_dismiss' | 'thumbs_down' | 'hovered_only';
  dwellMs: number;
}

export interface ProactiveToastTitleEvent {
  close: true;
  decision?: ProactiveToastDecision;
}

export const TOAST_WIDTH = 360;
export const TOAST_HEIGHT = 212;
export const TOAST_AUTO_HIDE_MS = 12_000;
export const TOAST_QUICK_DISMISS_MS = 2500;
const TITLE_PREFIX = '__RELAY_PROACTIVE_TOAST__:';

function safeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function parseToastTitleEvent(title: string, expectedItemId: string): ProactiveToastTitleEvent | undefined {
  if (!title.startsWith(TITLE_PREFIX)) return undefined;
  try {
    const data = JSON.parse(title.slice(TITLE_PREFIX.length)) as {
      action?: unknown;
      dwellMs?: unknown;
      hovered?: unknown;
    };
    const dwellMs = typeof data.dwellMs === 'number' && Number.isFinite(data.dwellMs) && data.dwellMs >= 0 ? Math.round(data.dwellMs) : 0;
    if (data.action === 'copy') return { close: true, decision: { itemId: expectedItemId, feedback: 'copy', dwellMs } };
    if (data.action === 'delegate') return { close: true, decision: { itemId: expectedItemId, feedback: 'delegate', dwellMs } };
    if (data.action === 'thumbs_down') return { close: true, decision: { itemId: expectedItemId, feedback: 'thumbs_down', dwellMs } };
    if (data.action === 'dismiss') {
      return {
        close: true,
        decision: {
          itemId: expectedItemId,
          feedback: dwellMs < TOAST_QUICK_DISMISS_MS ? 'quick_dismiss' : 'dismiss',
          dwellMs,
        },
      };
    }
    if (data.action === 'timeout') {
      if (data.hovered === true && dwellMs >= 4000) {
        return { close: true, decision: { itemId: expectedItemId, feedback: 'hovered_only', dwellMs } };
      }
      return { close: true };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function buildProactiveToastHtml(o: {
  item: ProactiveToastPayload;
  labels: ProactiveToastLabels;
  dark: boolean;
  lang: string;
}): string {
  const colors = o.dark
    ? { bg: '#16181d', card: '#1e2128', border: '#2f3440', text: '#eef1f6', muted: '#9aa3b2', accent: '#6ea8fe', accentFg: '#0c111b' }
    : { bg: '#f6f7f9', card: '#ffffff', border: '#d8dde6', text: '#141820', muted: '#5a6375', accent: '#1a62d6', accentFg: '#ffffff' };

  const cfg = safeJson({
    item: o.item,
    labels: o.labels,
    autoHideMs: TOAST_AUTO_HIDE_MS,
    prefix: TITLE_PREFIX,
  });

  return `<!DOCTYPE html>
<html lang="${o.lang === 'zh-TW' ? 'zh-Hant' : 'en'}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 100%; height: 100%; overflow: hidden; background: transparent; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; color: ${colors.text}; }
  .card {
    height: 100%; display: flex; flex-direction: column; gap: 8px; padding: 14px 16px;
    background: ${colors.card}; border: 1px solid ${colors.border}; border-radius: 14px;
    box-shadow: 0 12px 32px rgba(0,0,0,0.22);
  }
  .head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .badge { font-size: 11px; font-weight: 600; color: ${colors.accent}; letter-spacing: 0.02em; }
  .title { font-size: 14px; font-weight: 600; line-height: 1.3; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .evidence { font-size: 12px; color: ${colors.muted}; line-height: 1.4; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .route { font-size: 11px; color: ${colors.muted}; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .actions { margin-top: auto; display: flex; align-items: center; gap: 6px; }
  button {
    border: 1px solid ${colors.border}; background: transparent; color: ${colors.text};
    border-radius: 8px; padding: 6px 10px; font-size: 12px; font-weight: 500; cursor: pointer;
  }
  button.primary { background: ${colors.accent}; color: ${colors.accentFg}; border-color: transparent; }
  button.ghost { color: ${colors.muted}; margin-left: auto; }
  button:hover { opacity: 0.9; }
</style>
</head>
<body>
<div class="card" id="card">
  <div class="head">
    <span class="badge" id="badge"></span>
    <span class="route" id="route"></span>
  </div>
  <div class="title" id="title"></div>
  <div class="evidence" id="evidence"></div>
  <div class="actions">
    <button type="button" class="primary" id="primary"></button>
    <button type="button" id="thumbs"></button>
    <button type="button" class="ghost" id="dismiss"></button>
  </div>
</div>
<script>
(function () {
  var cfg = ${cfg};
  var shownAt = Date.now();
  var hovered = false;
  var hoverEnteredAt = 0;
  var totalHoverMs = 0;
  var timer = null;
  var sent = false;

  document.getElementById('badge').textContent = cfg.labels.badge;
  document.getElementById('title').textContent = cfg.item.title || '';
  document.getElementById('evidence').textContent = cfg.item.evidence || '';
  document.getElementById('route').textContent = cfg.item.routeSummary || '';
  var primary = document.getElementById('primary');
  primary.textContent = cfg.item.kind === 'content' ? cfg.labels.copy : cfg.labels.delegate;
  document.getElementById('thumbs').textContent = cfg.labels.notHelpful;
  document.getElementById('dismiss').textContent = cfg.labels.dismiss;

  function emit(action) {
    if (sent) return;
    sent = true;
    clearTimeout(timer);
    if (hovered && hoverEnteredAt) totalHoverMs += Date.now() - hoverEnteredAt;
    document.title = cfg.prefix + JSON.stringify({
      action: action,
      dwellMs: Math.max(Date.now() - shownAt, totalHoverMs),
      hovered: totalHoverMs > 0 || hovered
    });
  }

  function arm() {
    clearTimeout(timer);
    timer = setTimeout(function () { if (!hovered) emit('timeout'); }, cfg.autoHideMs);
  }

  var card = document.getElementById('card');
  card.addEventListener('mouseenter', function () {
    hovered = true;
    hoverEnteredAt = Date.now();
    clearTimeout(timer);
  });
  card.addEventListener('mouseleave', function () {
    hovered = false;
    if (hoverEnteredAt) {
      totalHoverMs += Date.now() - hoverEnteredAt;
      hoverEnteredAt = 0;
    }
    arm();
  });

  primary.addEventListener('click', function () { emit(cfg.item.kind === 'content' ? 'copy' : 'delegate'); });
  document.getElementById('thumbs').addEventListener('click', function () { emit('thumbs_down'); });
  document.getElementById('dismiss').addEventListener('click', function () { emit('dismiss'); });
  arm();
})();
</script>
</body>
</html>`;
}
