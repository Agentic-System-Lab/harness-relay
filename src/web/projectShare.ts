// Pure (DOM-free) builders for Project Sharing (multi-file secret gist: `index.html` project hub +
// per-task `task-<n>.html` subpages, static SVG Task Map, and copyable Markdown).

import {
  PROJECT_BRIEF_FILENAME,
  TASK_CARD_STATUSES,
  providerLabel,
  type Conversation,
  type ConversationSummary,
  type ProjectLedgerEntry,
  type ProjectShareFileRef,
  type ProjectShareSections,
  type Provider,
  type ShareFileInfo,
  type TaskBoard,
  type TaskCard,
  type TaskCardStatus,
  type TaskMessage,
  type WhiteboardView,
} from '../shared/types';
import { exportWhiteboardMarkdown, exportWhiteboardShareHtml } from '../shared/whiteboard';
import {
  isProjectShareAnchor,
  PROJECT_SHARE_INDEX,
  projectLedgerShareable,
  projectMessageShareable,
  projectPageHref,
  projectTaskFile,
} from '../shared/projectShare';
import { shareFileHref } from '../shared/share';
import { dependsGraph } from '../shared/taskDepends';
import { conversationMarkdown } from './copy';
import type { Messages } from './i18n';
import { clip, plainLine } from './plainText';
import { replyElementId } from './review';
import { SHARE_OPENING_CHARS, escapeHtml, shareAgents, shareFooter, shareInfoBar } from './share';
import { cardsByThread, projectProgress, taskDecision, taskFinished } from './taskGroups';
import { isWaypoint, taskMapLayout, taskRelations } from './taskMap';
import { convStatus, formatBytes } from './util';

/** Stable key for deduplicating `ProjectShareFileRef` entries across tasks and goal attachments. */
export function projectShareFileKey(ref: ProjectShareFileRef): string {
  return ref.kind === 'goal' ? `goal\n${ref.attachmentId}` : `reply\n${ref.conversationId}\n${ref.messageId}\n${ref.path}`;
}

/** The `ProjectShareFileRef`s chosen in the dialog (`files[i].refs` name places in `refs`), in order. */
export function chosenProjectFileRefs(refs: ProjectShareFileRef[], files: ShareFileInfo[], chosen: boolean[]): ProjectShareFileRef[] {
  const picked = new Set<number>();
  files.forEach((f, i) => {
    if (chosen[i] && !f.problem) f.refs.forEach((r) => picked.add(r));
  });
  return refs.filter((_, i) => picked.has(i));
}

/** Deterministic map from selected task conversation id to its gist filename (`task-1.html`, ...). */
export function projectTaskFileMap(selectedIds: readonly string[]): Map<string, string> {
  const map = new Map<string, string>();
  selectedIds.forEach((id, i) => map.set(id, projectTaskFile(i + 1)));
  return map;
}

/** Distinct coding agents that answered across a project's conversations, in first-seen order. */
export function projectShareAgents(conversations: readonly Conversation[]): Provider[] {
  const seen = new Set<Provider>();
  for (const conv of conversations) {
    for (const provider of shareAgents(conv.messages)) seen.add(provider);
  }
  return [...seen];
}

/** What link previews (`<meta name="description">`) show for a shared project. */
export function projectShareSummary(o: {
  board: Pick<TaskBoard, 'goal' | 'threads' | 'cards' | 'plan' | 'adjustmentPlan'>;
  threads: readonly ConversationSummary[];
  conversations: readonly Conversation[];
  t: Messages;
}): string {
  const progress = projectProgress(o.board, o.threads);
  const parts: string[] = [];
  if (progress.tasks.total > 0) parts.push(o.t.share.project.summaryProgress(progress.tasks.done, progress.tasks.total));
  else if (o.threads.length > 0) parts.push(o.t.share.project.summaryTasks(o.threads.length));
  const agents = projectShareAgents(o.conversations).map((p) => providerLabel(p));
  if (agents.length) parts.push(o.t.share.page.members(agents));
  const goal = o.board.goal ? clip(plainLine(o.board.goal), SHARE_OPENING_CHARS) : '';
  if (goal) parts.push(goal);
  return parts.join(' · ');
}

/**
 * Top navigation bar inserted on every shared project task subpage (`task-1.html`, ...):
 * links back to `index.html` and between sibling included task pages using `relay-share-page:` placeholders.
 */
export function projectTaskNavBar(o: {
  projectName: string;
  index: number;
  total: number;
  prevFile?: string;
  nextFile?: string;
  t: Messages;
}): string {
  const p = o.t.share.project;
  const back = `<a class="share-project-back" href="${escapeHtml(projectPageHref(PROJECT_SHARE_INDEX))}">${escapeHtml(p.backToProject(o.projectName))}</a>`;
  const pos = `<span class="share-project-nav-pos">${escapeHtml(p.taskPosition(o.index, o.total))}</span>`;
  const siblings: string[] = [];
  if (o.prevFile) siblings.push(`<a href="${escapeHtml(projectPageHref(o.prevFile))}">${escapeHtml(p.prevTask)}</a>`);
  if (o.nextFile) siblings.push(`<a href="${escapeHtml(projectPageHref(o.nextFile))}">${escapeHtml(p.nextTask)}</a>`);
  const sibHtml = siblings.length ? `<span class="share-project-nav-siblings">${siblings.join('')}</span>` : '';
  return `<nav class="share-project-nav" aria-label="${escapeHtml(o.projectName)}">${back}${pos}${sibHtml}</nav>`;
}

/**
 * Estimates visual display width units for a grapheme in a 13px sans-serif SVG label
 * (CJK / full-width / emoji ≈ 2 units, wide uppercase ≈ 1.25, standard Latin ≈ 1, narrow ≈ 0.6).
 */
const WIDE_GLYPH =
  /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\u3000-\u303f\uff01-\uff60\uffe0-\uffe6\p{Extended_Pictographic}]/u;
const NARROW_GLYPH = /^[ilI1.,:;'"!|`()[\]{}\s]$/;
const WIDE_LATIN = /^[A-ZWM@#%&]$/;

function svgGlyphUnits(g: string): number {
  if (WIDE_GLYPH.test(g)) return 2;
  if (NARROW_GLYPH.test(g)) return 0.6;
  if (WIDE_LATIN.test(g)) return 1.25;
  return 1;
}

/**
 * Truncates `text` by visual display width (accounting for 2× wide CJK/emoji glyphs) so SVG labels
 * fit cleanly inside fixed-width cards and always end with a single `…` when clipped.
 */
export function clipSvgLabel(text: string, maxUnits: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean || maxUnits <= 0) return '';
  const chars =
    typeof Intl.Segmenter === 'function'
      ? Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(clean), (s) => s.segment)
      : Array.from(clean);
  let total = 0;
  for (const ch of chars) total += svgGlyphUnits(ch);
  if (total <= maxUnits) return clean;
  const budget = Math.max(0, maxUnits - 1.4);
  let used = 0;
  let out = '';
  for (const ch of chars) {
    const w = svgGlyphUnits(ch);
    if (used + w > budget) break;
    out += ch;
    used += w;
  }
  return `${out.trimEnd()}…`;
}

/**
 * Deterministic, zero-JS static SVG Task Map rendered directly from `taskRelations()` + `taskMapLayout()`.
 * Works in light and dark mode via CSS variables; included task nodes are clickable `relay-share-page:` links.
 */
export function renderStaticProjectMapSvg(o: {
  board: Pick<TaskBoard, 'name' | 'threads' | 'cards' | 'links'>;
  threads: readonly ConversationSummary[];
  taskFiles: ReadonlyMap<string, string>;
  messageCounts?: ReadonlyMap<string, number>;
  t: Messages;
}): string {
  if (!o.threads.length) return '';
  const graph = dependsGraph(o.board.threads);
  const relations = taskRelations(o.threads, o.board.links, o.board.cards, graph);
  const layout = taskMapLayout(
    o.threads.map((c) => c.id),
    relations,
  );
  const byId = new Map(o.threads.map((c) => [c.id, c]));
  const metaById = new Map(o.board.threads.map((th) => [th.id, th]));
  const assigned = cardsByThread(o.board.cards);

  const NODE_W = 210;
  const NODE_H = 68;
  const COL_GAP = 72;
  const ROW_GAP = 20;
  const PAD = 20;

  // Place linked layers left-to-right, and standalone tasks in a neat row underneath (or as a single grid when no edges).
  const coords = new Map<string, { x: number; y: number }>();
  const realLayers = layout.layers.map((col) => col.filter((id) => !isWaypoint(id))).filter((col) => col.length > 0);
  let maxLayerY = PAD;
  realLayers.forEach((col, cIdx) => {
    const x = PAD + cIdx * (NODE_W + COL_GAP);
    col.forEach((id, rIdx) => {
      const y = PAD + rIdx * (NODE_H + ROW_GAP);
      coords.set(id, { x, y });
      maxLayerY = Math.max(maxLayerY, y + NODE_H);
    });
  });

  const aloneCols = Math.max(1, Math.min(4, realLayers.length || 3));
  const aloneStartY = realLayers.length ? maxLayerY + 32 : PAD;
  let maxX = PAD + Math.max(1, realLayers.length) * NODE_W + Math.max(0, realLayers.length - 1) * COL_GAP;
  let maxY = maxLayerY;
  layout.unlinked.forEach((id, idx) => {
    const col = idx % aloneCols;
    const row = Math.floor(idx / aloneCols);
    const x = PAD + col * (NODE_W + 24);
    const y = aloneStartY + row * (NODE_H + ROW_GAP);
    coords.set(id, { x, y });
    maxX = Math.max(maxX, x + NODE_W);
    maxY = Math.max(maxY, y + NODE_H);
  });

  const width = Math.max(320, maxX + PAD);
  const height = Math.max(NODE_H + PAD * 2, maxY + PAD);

  const edgeSvg: string[] = [];
  for (const edge of layout.edges) {
    const a = coords.get(edge.from);
    const b = coords.get(edge.to);
    if (!a || !b) continue;
    const forward = edge.forward;
    const msgs = (forward?.messages ?? 0) + (edge.back?.messages ?? 0);
    const dependsOnly = Boolean(forward?.depends) && msgs === 0 && !forward?.cards && !forward?.branch;
    const x1 = a.x + NODE_W;
    const y1 = a.y + NODE_H / 2;
    const x2 = b.x;
    const y2 = b.y + NODE_H / 2;
    const dx = Math.max(28, Math.abs(x2 - x1) * 0.45);
    const stroke = dependsOnly ? 'var(--muted, #71717a)' : 'var(--info, #2563eb)';
    const dash = dependsOnly ? ' stroke-dasharray="5 4"' : '';
    const strokeWidth = msgs >= 4 ? 2.6 : msgs >= 2 ? 2.1 : 1.6;
    const marker = dependsOnly ? 'url(#share-arrow-dep)' : 'url(#share-arrow-msg)';
    edgeSvg.push(
      `<path d="M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2 - 4} ${y2}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}"${dash} marker-end="${marker}" opacity="0.85" />`,
    );
  }

  const clipDefs: string[] = [];
  const nodeSvg: string[] = [];
  let nodeIdx = 0;
  for (const [id, pos] of coords.entries()) {
    const conv = byId.get(id);
    if (!conv) continue;
    const meta = metaById.get(id);
    const isDiscovery = (meta?.role ?? conv.taskRole) === 'discovery';
    const cards = assigned.get(id) ?? [];
    const done = !isDiscovery && taskFinished(conv, cards, taskDecision(convStatus(conv, undefined)));
    const dotColor = isDiscovery
      ? 'var(--muted, #71717a)'
      : done
        ? 'var(--ok, #16a34a)'
        : meta?.held
          ? 'var(--muted, #71717a)'
          : 'var(--info, #2563eb)';
    const doneCards = cards.filter((c) => c.status === 'done').length;
    const msgCount = o.messageCounts?.get(id);
    const rawSub = isDiscovery
      ? o.t.share.project.taskDiscovery
      : cards.length
        ? `${doneCards}/${cards.length}`
        : msgCount !== undefined && msgCount > 0
          ? o.t.share.project.taskMessagesCount(msgCount)
          : '';
    const file = o.taskFiles.get(id);
    const title = clipSvgLabel(conv.title, 21);
    const sub = clipSvgLabel(rawSub, file ? 20 : 24);
    const borderColor = file ? 'var(--info, #2563eb)' : 'var(--border, #e4e4e7)';
    const idx = ++nodeIdx;
    const titleClipId = `share-node-title-${idx}`;
    const subClipId = `share-node-sub-${idx}`;
    clipDefs.push(
      `<clipPath id="${titleClipId}"><rect x="${pos.x + 26}" y="${pos.y + 4}" width="${NODE_W - 38}" height="34" /></clipPath>`,
      `<clipPath id="${subClipId}"><rect x="${pos.x + 14}" y="${pos.y + 34}" width="${file ? NODE_W - 44 : NODE_W - 28}" height="28" /></clipPath>`,
    );
    const inner =
      `<title>${escapeHtml(conv.title)}</title>` +
      `<rect x="${pos.x}" y="${pos.y}" width="${NODE_W}" height="${NODE_H}" rx="10" fill="var(--bg, #ffffff)" stroke="${borderColor}" stroke-width="${file ? 1.5 : 1}" />` +
      `<circle cx="${pos.x + 16}" cy="${pos.y + 24}" r="4.5" fill="${dotColor}" />` +
      `<text x="${pos.x + 28}" y="${pos.y + 28}" clip-path="url(#${titleClipId})" fill="var(--text, #18181b)" font-size="13" font-weight="600" font-family="var(--font, sans-serif)">${escapeHtml(title)}</text>` +
      `<text x="${pos.x + 16}" y="${pos.y + 50}" clip-path="url(#${subClipId})" fill="var(--muted, #71717a)" font-size="11.5" font-family="var(--font, sans-serif)">${escapeHtml(sub)}</text>` +
      (file
        ? `<text x="${pos.x + NODE_W - 14}" y="${pos.y + 50}" text-anchor="end" fill="var(--info, #2563eb)" font-size="11.5" font-weight="600" font-family="var(--font, sans-serif)">→</text>`
        : '');
    if (file) {
      nodeSvg.push(`<a href="${escapeHtml(projectPageHref(file))}">${inner}</a>`);
    } else {
      nodeSvg.push(`<g>${inner}</g>`);
    }
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(o.board.name)}">` +
    '<defs>' +
    '<marker id="share-arrow-msg" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="var(--info, #2563eb)" /></marker>' +
    '<marker id="share-arrow-dep" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="var(--muted, #71717a)" /></marker>' +
    clipDefs.join('') +
    '</defs>' +
    edgeSvg.join('') +
    nodeSvg.join('') +
    '</svg>'
  );
}

/**
 * Renders the zero-JS HTML body for the shared project hub (`index.html`).
 * Strictly omits private/local-only fields (`root`, `extraRoots`, `permission`, `budget`,
 * `asks`, pending/rejected ledger entries, and held cross-thread messages).
 */
export function renderProjectHubHtml(o: {
  board: TaskBoard;
  threads: readonly ConversationSummary[];
  ledger: readonly ProjectLedgerEntry[];
  sections: ProjectShareSections;
  taskFiles: ReadonlyMap<string, string>;
  messageCounts?: ReadonlyMap<string, number>;
  goalFileIndices: ReadonlyMap<string, number>;
  briefHtml?: string;
  whiteboard?: WhiteboardView | null;
  boardIconSvg: string;
  logoSvg: string;
  linkIconSvg: string;
  sharedOn: string;
  sharedDateTime: string;
  lang: string;
  t: Messages;
}): string {
  const { board, threads, sections, taskFiles, t, lang } = o;
  const p = t.share.project;
  const k = t.taskGroup;
  const dateFmt = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' });
  const threadMeta = new Map(board.threads.map((th) => [th.id, th]));
  const threadTitle = (id: string | undefined) => (id ? (threads.find((c) => c.id === id)?.title ?? threadMeta.get(id)?.title) : undefined);

  const activeLedger = o.ledger.filter((e) => projectLedgerShareable(e.state));
  const sharedMessages = board.messages.filter((m) => projectMessageShareable(Boolean(m.held), Boolean(m.text.trim())));
  const progress = projectProgress(board, threads);

  const showMap = sections.map && threads.length > 0;
  const showWhiteboard = Boolean(sections.whiteboard && o.whiteboard && o.whiteboard.pages.some((pg) => !pg.archived));
  const showBoard = sections.board && board.cards.length > 0;
  const showMessages = sections.messages && sharedMessages.length > 0;
  const showLedger = sections.ledger && activeLedger.length > 0;
  const showTasks = threads.length > 0;

  // Section jump nav
  const jumpItems: [string, string][] = [];
  if (sections.goal) jumpItems.push(['#overview', p.navOverview]);
  if (showWhiteboard) jumpItems.push(['#whiteboard', t.whiteboard.panelTitle]);
  if (showMap) jumpItems.push(['#map', p.navMap]);
  if (showTasks) jumpItems.push(['#tasks', `${p.navTasks} (${threads.length})`]);
  if (showBoard) jumpItems.push(['#board', `${p.navBoard} (${board.cards.length})`]);
  if (showMessages) jumpItems.push(['#messages', `${p.navMessages} (${sharedMessages.length})`]);
  if (showLedger) jumpItems.push(['#ledger', `${p.navLedger} (${activeLedger.length})`]);
  const jumpHtml =
    jumpItems.length > 1
      ? `<nav class="share-project-jump" aria-label="${escapeHtml(board.name)}">${jumpItems
          .map(([href, label]) => `<a href="${href}">${escapeHtml(label)}</a>`)
          .join('')}</nav>`
      : '';

  // Goal attachments (excluding project-brief.md when already rendered inline)
  const otherGoalAttachments = (board.goalAttachments ?? []).filter((a) => !(o.briefHtml && a.name === PROJECT_BRIEF_FILENAME));
  const goalAttachmentsHtml =
    sections.goal && otherGoalAttachments.length > 0
      ? `<div class="share-project-attachments" aria-label="${escapeHtml(p.goalAttachmentsHeading)}">${otherGoalAttachments
          .map((a) => {
            const idx = o.goalFileIndices.get(a.id);
            const label = `${escapeHtml(a.name)} <span class="muted">(${escapeHtml(formatBytes(a.size))})</span>`;
            return idx !== undefined
              ? `<a class="file-chip" href="${escapeHtml(shareFileHref(idx))}" target="_blank" rel="noopener noreferrer">${label}</a>`
              : `<span class="file-chip">${label}</span>`;
          })
          .join('')}</div>`
      : '';

  const briefSectionHtml =
    sections.goal && o.briefHtml
      ? `<details class="share-project-brief"><summary>${escapeHtml(p.briefHeading)}</summary><div class="share-project-brief-body">${o.briefHtml}</div></details>`
      : '';

  // Progress bar
  const pct = progress.percent ?? 0;
  const seg = (cls: string, count: number) =>
    count > 0 && progress.tasks.total > 0
      ? `<span class="share-progress-seg ${cls}" style="width:${((count / progress.tasks.total) * 100).toFixed(2)}%"></span>`
      : '';
  const progressHtml =
    sections.goal && progress.tasks.total > 0
      ? '<section class="share-project-progress">' +
        '<div class="share-progress-head">' +
        `<strong>${escapeHtml(k.projectProgress)}</strong>` +
        `<span class="muted small">${escapeHtml(p.summaryProgress(progress.tasks.done, progress.tasks.total))} · ${pct}%</span>` +
        '</div>' +
        `<div class="share-progress-bar" aria-hidden="true">${seg('done', progress.tasks.done)}${seg('active', progress.tasks.active)}${seg('attention', progress.tasks.attention)}${seg('pending', progress.tasks.pending)}</div>` +
        '<div class="share-progress-stats">' +
        `<span>${escapeHtml(k.progressBuckets.done)}: <strong>${progress.tasks.done}</strong></span>` +
        `<span>${escapeHtml(k.progressBuckets.active)}: <strong>${progress.tasks.active}</strong></span>` +
        `<span>${escapeHtml(k.progressBuckets.attention)}: <strong>${progress.tasks.attention}</strong></span>` +
        `<span>${escapeHtml(k.progressBuckets.pending)}: <strong>${progress.tasks.pending}</strong></span>` +
        '</div>' +
        '</section>'
      : '';

  // Header
  const headerHtml =
    '<header id="overview" class="share-project-header">' +
    `<span class="task-kicker">${o.boardIconSvg} ${escapeHtml(k.label)}</span>` +
    `<h1>${escapeHtml(board.name)}</h1>` +
    (sections.goal && board.goal ? `<p class="share-project-goal">${escapeHtml(board.goal)}</p>` : '') +
    '<dl class="share-project-dates">' +
    `<div><dt>${escapeHtml(k.projectCreated)}</dt><dd><time datetime="${new Date(board.since).toISOString()}">${escapeHtml(dateFmt.format(board.since))}</time></dd></div>` +
    `<div><dt>${escapeHtml(k.projectUpdated)}</dt><dd><time datetime="${new Date(board.updatedAt).toISOString()}">${escapeHtml(dateFmt.format(board.updatedAt))}</time></dd></div>` +
    '</dl>' +
    briefSectionHtml +
    goalAttachmentsHtml +
    '</header>';

  // Map section
  const mapSvg = showMap ? renderStaticProjectMapSvg({ board, threads, taskFiles, messageCounts: o.messageCounts, t }) : '';
  const mapHtml =
    showMap && mapSvg
      ? '<section id="map" class="share-project-section">' +
        `<h2>${escapeHtml(p.navMap)}</h2>` +
        `<div class="share-map-wrap">${mapSvg}` +
        '<div class="share-map-legend">' +
        `<span class="share-map-legend-item"><span class="share-map-line"></span>${escapeHtml(p.mapLegendMessages)}</span>` +
        `<span class="share-map-legend-item"><span class="share-map-line depends"></span>${escapeHtml(p.mapLegendDepends)}</span>` +
        '</div></div></section>'
      : '';

  const assignedCards = cardsByThread(board.cards);
  // Tasks list
  const tasksHtml = showTasks
    ? '<section id="tasks" class="share-project-section">' +
      `<h2>${escapeHtml(p.navTasks)} <span class="count-pill">${threads.length}</span></h2>` +
      '<ul class="share-task-list">' +
      threads
        .map((conv) => {
          const meta = threadMeta.get(conv.id);
          const file = taskFiles.get(conv.id);
          const isDiscovery = (meta?.role ?? conv.taskRole) === 'discovery';
          const done = !isDiscovery && taskFinished(conv, assignedCards.get(conv.id) ?? [], taskDecision(convStatus(conv, undefined)));
          const deps = (meta?.dependsOn ?? []).map((depId) => threadTitle(depId)).filter(Boolean) as string[];
          const titleEl = file
            ? `<a class="share-task-title" href="${escapeHtml(projectPageHref(file))}">${escapeHtml(conv.title)}</a>`
            : `<span class="share-task-title">${escapeHtml(conv.title)}</span>`;
          const openEl = file ? `<a class="share-task-open" href="${escapeHtml(projectPageHref(file))}">${escapeHtml(p.openTask)}</a>` : '';
          const badges: string[] = [];
          if (isDiscovery) badges.push(`<span class="badge">${escapeHtml(p.taskDiscovery)}</span>`);
          else if (done) badges.push(`<span class="badge">${escapeHtml(k.progressBuckets.done)}</span>`);
          const msgCount = o.messageCounts?.get(conv.id);
          if (msgCount !== undefined && msgCount > 0) badges.push(`<span>${escapeHtml(p.taskMessagesCount(msgCount))}</span>`);
          if (conv.agents.length) {
            badges.push(`<span>${escapeHtml(conv.agents.map((a) => `@${a.name}`).join(', '))}</span>`);
          }
          if (deps.length) badges.push(`<span>${escapeHtml(p.dependsOn(deps.join(t.common.listSeparator)))}</span>`);
          return (
            '<li class="share-task-item">' +
            `<div class="share-task-top">${titleEl}${openEl}</div>` +
            (meta?.purpose ? `<p class="share-task-purpose">${escapeHtml(meta.purpose)}</p>` : '') +
            (badges.length ? `<div class="share-task-meta">${badges.join(' · ')}</div>` : '') +
            '</li>'
          );
        })
        .join('') +
      '</ul></section>'
    : '';

  // Kanban board
  function safeProjectPageHref(file: string, messageId?: string): string {
    const anchor = messageId ? replyElementId(messageId) : undefined;
    return projectPageHref(file, anchor && isProjectShareAnchor(anchor) ? anchor : undefined);
  }

  const evidenceLabel = (kind: NonNullable<TaskCard['evidence']>['kind']) =>
    kind === 'verified' ? p.evidenceVerified : kind === 'approved' ? p.evidenceApproved : p.evidenceSelf;
  const boardHtml = showBoard
    ? '<section id="board" class="share-project-section">' +
      `<h2>${escapeHtml(p.navBoard)} <span class="count-pill">${board.cards.length}</span></h2>` +
      '<div class="share-board-cols">' +
      TASK_CARD_STATUSES.map((status: TaskCardStatus) => {
        const colCards = board.cards.filter((c) => c.status === status);
        return (
          '<div class="share-board-col">' +
          `<div class="share-board-col-head"><span>${escapeHtml(k.columns[status])}</span><span class="muted">${colCards.length}</span></div>` +
          (colCards.length
            ? colCards
                .map((card) => {
                  const assignedName = threadTitle(card.threadId);
                  const srcThreadId = card.source?.threadId ?? card.threadId;
                  const srcFile = srcThreadId ? taskFiles.get(srcThreadId) : undefined;
                  const srcHref = srcFile ? safeProjectPageHref(srcFile, card.source?.messageId) : undefined;
                  const footParts: string[] = [];
                  if (assignedName) footParts.push(`<span>${escapeHtml(assignedName)}</span>`);
                  if (card.evidence) footParts.push(`<span class="badge">${escapeHtml(evidenceLabel(card.evidence.kind))}</span>`);
                  if (srcHref) footParts.push(`<a href="${escapeHtml(srcHref)}">${escapeHtml(p.viewSource)}</a>`);
                  return (
                    '<article class="share-board-card">' +
                    `<div class="share-board-card-title">${escapeHtml(card.title)}</div>` +
                    (card.notes ? `<p class="share-board-card-notes">${escapeHtml(card.notes)}</p>` : '') +
                    (footParts.length ? `<div class="share-board-card-foot">${footParts.join('')}</div>` : '') +
                    '</article>'
                  );
                })
                .join('')
            : `<p class="muted small">${escapeHtml(p.noCards)}</p>`) +
          '</div>'
        );
      }).join('') +
      '</div></section>'
    : '';

  // Cross-task messages
  const renderTaskRef = (threadId: string | undefined, fallbackTitle: string) => {
    const file = threadId ? taskFiles.get(threadId) : undefined;
    return file
      ? `<a href="${escapeHtml(projectPageHref(file))}">${escapeHtml(fallbackTitle)}</a>`
      : `<strong>${escapeHtml(fallbackTitle)}</strong>`;
  };
  const messagesHtml = showMessages
    ? '<section id="messages" class="share-project-section">' +
      `<h2>${escapeHtml(p.navMessages)} <span class="count-pill">${sharedMessages.length}</span></h2>` +
      '<ul class="share-msg-list">' +
      sharedMessages
        .map((m: TaskMessage) => {
          const fromHtml = m.from
            ? `${renderTaskRef(m.from.threadId, m.from.title)} <span class="muted">(@${escapeHtml(m.from.name)})</span>`
            : `<strong>${escapeHtml(p.toUser)}</strong>`;
          const toHtml = m.toUser
            ? `<strong>${escapeHtml(p.toUser)}</strong>`
            : m.to
              ? renderTaskRef(m.to.threadId, m.to.title)
              : `<span class="muted">${escapeHtml(p.toAll)}</span>`;
          const handoffRows: [string, string][] = [];
          if (m.handoff?.owner) handoffRows.push([p.handoffOwner, m.handoff.owner]);
          if (m.handoff?.criteria) handoffRows.push([p.handoffCriteria, m.handoff.criteria]);
          if (m.handoff?.scope) handoffRows.push([p.handoffScope, m.handoff.scope]);
          if (m.handoff?.risks) handoffRows.push([p.handoffRisks, m.handoff.risks]);
          if (m.handoff?.artifact) handoffRows.push([p.handoffArtifact, m.handoff.artifact]);
          const handoffHtml = handoffRows.length
            ? `<dl class="share-handoff-grid">${handoffRows
                .map(([label, val]) => `<div class="share-handoff-row"><dt>${escapeHtml(label)}:</dt><dd>${escapeHtml(val)}</dd></div>`)
                .join('')}</dl>`
            : '';
          return (
            '<li class="share-msg-card">' +
            `<div class="share-msg-head">${fromHtml} <span class="muted">→</span> ${toHtml} <span class="muted small">${escapeHtml(dateFmt.format(m.createdAt))}</span></div>` +
            `<p class="share-msg-body">${escapeHtml(m.text)}</p>` +
            handoffHtml +
            '</li>'
          );
        })
        .join('') +
      '</ul></section>'
    : '';

  // Active Project Working State Ledger
  const ledgerHtml = showLedger
    ? '<section id="ledger" class="share-project-section">' +
      `<h2>${escapeHtml(p.navLedger)} <span class="count-pill">${activeLedger.length}</span></h2>` +
      '<ul class="share-ledger-list">' +
      activeLedger
        .map((e) => {
          const catLabel = t.longTerm.ledgerCategories[e.category] ?? e.category;
          const srcTitle = threadTitle(e.conversationId);
          const srcFile = e.conversationId ? taskFiles.get(e.conversationId) : undefined;
          const srcHref = srcFile ? safeProjectPageHref(srcFile, e.messageId) : undefined;
          const srcHtml = srcTitle
            ? srcHref
              ? `<a href="${escapeHtml(srcHref)}">${escapeHtml(srcTitle)}</a>`
              : `<span class="muted">${escapeHtml(srcTitle)}</span>`
            : '';
          const authorLabel = e.author.kind === 'agent' ? `@${e.author.name}` : undefined;
          return (
            '<li class="share-ledger-card">' +
            '<div class="share-ledger-head">' +
            `<span class="badge">${escapeHtml(catLabel)}</span>` +
            (authorLabel ? `<span class="muted small">${escapeHtml(authorLabel)}</span>` : '') +
            (srcHtml ? `<span class="muted small">· ${srcHtml}</span>` : '') +
            '</div>' +
            `<p class="share-ledger-summary">${escapeHtml(e.text)}</p>` +
            '</li>'
          );
        })
        .join('') +
      '</ul></section>'
    : '';

  const whiteboardHtml =
    showWhiteboard && o.whiteboard
      ? `<section id="whiteboard" class="share-project-section"><h2>${escapeHtml(t.whiteboard.panelTitle)}</h2>${exportWhiteboardShareHtml(o.whiteboard, lang === 'zh-TW' ? 'zh-TW' : 'en')}</section>`
      : '';

  return (
    '<div class="share-project-page">' +
    shareInfoBar({ title: board.name, shared: o.sharedOn, copy: t.share.page.copy }) +
    '<main class="share-project-inner">' +
    headerHtml +
    jumpHtml +
    progressHtml +
    whiteboardHtml +
    mapHtml +
    tasksHtml +
    boardHtml +
    messagesHtml +
    ledgerHtml +
    '</main>' +
    shareFooter({
      logo: o.logoSvg,
      icon: o.linkIconSvg,
      tagline: t.share.page.tagline,
      note: t.share.page.note(o.sharedDateTime),
      siteLabel: t.share.page.site,
    }) +
    '</div>'
  );
}

/** Pure Markdown export of a project (copyable without GitHub CLI). */
export function projectMarkdown(o: {
  board: TaskBoard;
  threads: readonly ConversationSummary[];
  conversations: readonly Conversation[];
  ledger: readonly ProjectLedgerEntry[];
  sections: ProjectShareSections;
  briefText?: string;
  whiteboard?: WhiteboardView | null;
  t: Messages;
}): string {
  const { board, threads, sections, t } = o;
  const p = t.share.project;
  const k = t.taskGroup;
  const lines: string[] = [`# ${board.name}`];
  const threadMeta = new Map(board.threads.map((th) => [th.id, th]));
  const threadTitle = (id: string | undefined) => (id ? (threads.find((c) => c.id === id)?.title ?? threadMeta.get(id)?.title) : undefined);

  if (sections.goal) {
    if (board.goal) lines.push('', `## ${k.goal}`, '', board.goal);
    const progress = projectProgress(board, threads);
    if (progress.tasks.total > 0) {
      lines.push(
        '',
        `**${k.projectProgress}:** ${p.summaryProgress(progress.tasks.done, progress.tasks.total)}${progress.percent !== undefined ? ` (${progress.percent}%)` : ''}`,
      );
    }
    if (o.briefText?.trim()) lines.push('', `## ${p.briefHeading}`, '', o.briefText.trim());
  }

  if (sections.whiteboard && o.whiteboard?.pages.some((pg) => !pg.archived)) {
    const mdLang = t.langName === '繁體中文' ? 'zh-TW' : 'en';
    lines.push('', `## ${t.whiteboard.panelTitle}`, '', exportWhiteboardMarkdown(o.whiteboard, mdLang).trim());
  }

  if (threads.length > 0) {
    lines.push('', `## ${p.navTasks}`, '');
    for (const conv of threads) {
      const meta = threadMeta.get(conv.id);
      const purpose = meta?.purpose ? ` — ${meta.purpose}` : '';
      const deps = (meta?.dependsOn ?? []).map((id) => threadTitle(id)).filter(Boolean);
      const depNote = deps.length ? ` (${p.dependsOn(deps.join(', '))})` : '';
      lines.push(`- **${conv.title}**${purpose}${depNote}`);
    }
  }

  if (sections.board && board.cards.length > 0) {
    lines.push('', `## ${p.navBoard}`);
    for (const status of TASK_CARD_STATUSES) {
      const col = board.cards.filter((c) => c.status === status);
      if (!col.length) continue;
      lines.push('', `### ${k.columns[status]}`, '');
      for (const card of col) {
        const who = threadTitle(card.threadId);
        const tail = [who ? `[${who}]` : '', card.notes ? `— ${card.notes}` : ''].filter(Boolean).join(' ');
        lines.push(`- ${card.title}${tail ? ` ${tail}` : ''}`);
      }
    }
  }

  const activeLedger = o.ledger.filter((e) => projectLedgerShareable(e.state));
  if (sections.ledger && activeLedger.length > 0) {
    lines.push('', `## ${p.navLedger}`, '');
    for (const e of activeLedger) {
      const cat = t.longTerm.ledgerCategories[e.category] ?? e.category;
      lines.push(`- **[${cat}]** ${e.text}`);
    }
  }

  const sharedMessages = board.messages.filter((m) => projectMessageShareable(Boolean(m.held), Boolean(m.text.trim())));
  if (sections.messages && sharedMessages.length > 0) {
    lines.push('', `## ${p.navMessages}`, '');
    for (const m of sharedMessages) {
      const from = m.from ? `${m.from.title} (@${m.from.name})` : p.toUser;
      const to = m.toUser ? p.toUser : m.to ? m.to.title : p.toAll;
      lines.push(`- **${from} → ${to}**: ${m.text}`);
    }
  }

  if (o.conversations.length > 0) {
    lines.push('', '---');
    for (const conv of o.conversations) {
      lines.push('', conversationMarkdown(conv, t));
    }
  }

  return lines.join('\n').trim() + '\n';
}
