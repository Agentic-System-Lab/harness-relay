import { randomUUID } from 'node:crypto';
import {
  WHITEBOARD_LIMITS,
  type Lang,
  type TaskReview,
  type WhiteboardComment,
  type WhiteboardCommentStatus,
  type WhiteboardCommentTarget,
  type WhiteboardDiff,
  type WhiteboardLegendItem,
  type WhiteboardNodeRef,
  type WhiteboardNodeStatus,
  type WhiteboardPage,
  type WhiteboardRevision,
  type WhiteboardRevisionKind,
  type WhiteboardRevisionSummary,
  type WhiteboardScope,
  type WhiteboardView,
} from '../shared/types';
import {
  applyBlueprintLockToPages,
  buildWhiteboardPageTree,
  canReparentWhiteboardPage,
  computePageProgress,
  computeWhiteboardProgress,
  defaultWhiteboardLegend,
  diffWhiteboardPages,
  effectiveWhiteboardScope,
  flattenPageTree,
  isWhiteboardNodeStatus,
  linkedNodeAutoSolidifies,
  normalizeWhiteboardGraph,
  sanitizeLegend,
  sanitizeNodeRef,
  whiteboardCommentDispatchAllowed,
  whiteboardDigest,
  whiteboardPageDepth,
  type WhiteboardPatchOp,
} from '../shared/whiteboard';
import { nul, transaction, type Database } from './db';
import { HttpError } from './errors';
import { dataAttr, dataBody, type GatewayTool } from './gateway';
import type { Hub } from './hub';
import { redactKeyFormats } from './redact';

/*
 * Hierarchical Workflow Whiteboard (Blueprint Canvas) persistence, scope resolution,
 * SSE fan-out, prompt state injection, revision snapshots/diffs, linked-task auto-solidification,
 * and built-in Gateway MCP tools (`whiteboard_get`, `whiteboard_upsert_page`,
 * `whiteboard_set_status`, `whiteboard_resolve_comments`).
 */

interface BoardRow {
  id: string;
  scope: WhiteboardScope;
  scope_id: string;
  title: string;
  version: number;
  locked_revision_id: string | null;
  legend_json: string | null;
  created_at: number;
  updated_at: number;
}

interface PageRow {
  id: string;
  board_id: string;
  title: string;
  parent_page_id: string | null;
  parent_target_id: string | null;
  sort_order: number;
  archived: number;
  graph_json: string;
  created_at: number;
  updated_at: number;
}

interface CommentRow {
  id: string;
  board_id: string;
  page_id: string;
  target_type: WhiteboardCommentTarget;
  target_id: string | null;
  x: number | null;
  y: number | null;
  body: string;
  author_kind: 'user' | 'agent';
  author_name: string;
  status: WhiteboardCommentStatus;
  resolution: string | null;
  sent_message_id: string | null;
  created_at: number;
  updated_at: number;
}

interface RevisionRow {
  id: string;
  board_id: string;
  version: number;
  label: string;
  kind: WhiteboardRevisionKind;
  summary: string | null;
  pages_json: string;
  created_at: number;
  created_by: string;
}

const VALID_TARGETS = new Set<WhiteboardCommentTarget>(['node', 'group', 'edge', 'canvas']);
const VALID_SCOPES = new Set<WhiteboardScope>(['project', 'conversation']);

const cut = (s: string, max: number): string => ([...s].length > max ? [...s].slice(0, max).join('') : s);
const cleanLine = (v: unknown, max: number): string => (typeof v === 'string' ? cut(v.replace(/\s+/g, ' ').trim(), max) : '');

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function rowToPage(r: PageRow): WhiteboardPage {
  return {
    id: r.id,
    boardId: r.board_id,
    title: r.title,
    parentPageId: r.parent_page_id,
    parentTargetId: r.parent_target_id,
    sortOrder: r.sort_order,
    archived: r.archived === 1,
    graph: normalizeWhiteboardGraph(parseJson(r.graph_json, {})),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function rowToComment(r: CommentRow): WhiteboardComment {
  return {
    id: r.id,
    boardId: r.board_id,
    pageId: r.page_id,
    targetType: VALID_TARGETS.has(r.target_type) ? r.target_type : 'canvas',
    ...(r.target_id ? { targetId: r.target_id } : {}),
    ...(r.x !== null && Number.isFinite(r.x) ? { x: r.x } : {}),
    ...(r.y !== null && Number.isFinite(r.y) ? { y: r.y } : {}),
    body: r.body,
    authorKind: r.author_kind === 'agent' ? 'agent' : 'user',
    authorName: r.author_name,
    status: r.status === 'resolved' ? 'resolved' : 'open',
    ...(r.resolution ? { resolution: r.resolution } : {}),
    ...(r.sent_message_id ? { sentMessageId: r.sent_message_id } : {}),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function rowToRevisionSummary(r: RevisionRow): WhiteboardRevisionSummary {
  const pages = parseJson<WhiteboardPage[]>(r.pages_json, []);
  const prog = computeWhiteboardProgress(pages);
  return {
    id: r.id,
    version: r.version,
    label: r.label,
    kind: r.kind === 'blueprint_lock' ? 'blueprint_lock' : 'snapshot',
    ...(r.summary ? { summary: r.summary } : {}),
    pageCount: pages.filter((p) => !p.archived).length,
    nodeCount: prog.total,
    doneCount: prog.done,
    createdAt: r.created_at,
    createdBy: r.created_by,
  };
}

export function isWhiteboardScope(v: string): v is WhiteboardScope {
  return VALID_SCOPES.has(v as WhiteboardScope);
}

export interface UpsertPageInput {
  pageId?: string;
  requireExisting?: boolean;
  title?: string;
  parentPageId?: string | null;
  parentTargetId?: string | null;
  sortOrder?: number;
  archived?: boolean;
  graph?: unknown;
  /** Redact known API key formats when written by an agent. */
  byAgent?: boolean;
}

export interface NodeStatusUpdateInput {
  pageId?: string;
  nodeId: string;
  status: WhiteboardNodeStatus;
  evidence?: string;
  refs?: WhiteboardNodeRef;
  byAgent?: boolean;
}

export class WhiteboardService {
  constructor(
    private readonly db: Database,
    private readonly hub: Hub,
  ) {}

  /** Resolves the effective whiteboard scope for a conversation: project board when inside a project, else conversation board. */
  resolveScopeForConversation(convId: string): { scope: WhiteboardScope; scopeId: string; title: string } | undefined {
    const row = this.db
      .prepare(
        `SELECT c.id, c.title, c.group_id, g.name AS group_name, g.task_since
         FROM conversations c
         LEFT JOIN conversation_groups g ON g.id = c.group_id
         WHERE c.id = ?`,
      )
      .get(convId) as
      { id: string; title: string; group_id: string | null; group_name: string | null; task_since: number | null } | undefined;
    if (!row) return undefined;
    const inProject = Boolean(row.group_id && row.task_since !== null);
    const scope = effectiveWhiteboardScope(inProject);
    if (scope === 'project') {
      return { scope: 'project', scopeId: row.group_id!, title: row.group_name || row.title };
    }
    return { scope: 'conversation', scopeId: row.id, title: row.title };
  }

  /** Verifies that the target project or conversation actually exists before creating a board for it. */
  assertScopeExists(scope: WhiteboardScope, scopeId: string): { defaultTitle: string } {
    if (scope === 'project') {
      const g = this.db.prepare('SELECT name, task_since FROM conversation_groups WHERE id = ?').get(scopeId) as
        { name: string; task_since: number | null } | undefined;
      if (!g || g.task_since === null) throw new HttpError(404, 'Project not found');
      return { defaultTitle: g.name };
    }
    const c = this.db.prepare('SELECT title FROM conversations WHERE id = ?').get(scopeId) as { title: string } | undefined;
    if (!c) throw new HttpError(404, 'Conversation not found');
    return { defaultTitle: c.title };
  }

  get(scope: WhiteboardScope, scopeId: string): WhiteboardView | null {
    const row = this.db.prepare('SELECT * FROM whiteboards WHERE scope = ? AND scope_id = ?').get(scope, scopeId) as BoardRow | undefined;
    return row ? this.loadView(row) : null;
  }

  getById(boardId: string): WhiteboardView | null {
    const row = this.db.prepare('SELECT * FROM whiteboards WHERE id = ?').get(boardId) as BoardRow | undefined;
    return row ? this.loadView(row) : null;
  }

  /** Returns the effective whiteboard for a conversation (its project's board when in a project, or its own). */
  getForConversation(convId: string): WhiteboardView | null {
    const resolved = this.resolveScopeForConversation(convId);
    if (!resolved) return null;
    return this.get(resolved.scope, resolved.scopeId);
  }

  getOrCreate(
    scope: WhiteboardScope,
    scopeId: string,
    opts: { title?: string; lang?: Lang; initialPageTitle?: string } = {},
  ): WhiteboardView {
    const existing = this.get(scope, scopeId);
    if (existing) return existing;
    const { defaultTitle } = this.assertScopeExists(scope, scopeId);
    const now = Date.now();
    const boardId = `wb_${randomUUID().slice(0, 12)}`;
    const pageId = `wbp_${randomUUID().slice(0, 12)}`;
    const lang = opts.lang ?? 'zh-TW';
    const title =
      cleanLine(opts.title, WHITEBOARD_LIMITS.titleChars) || defaultTitle || (lang === 'zh-TW' ? '工作流程白板' : 'Workflow Whiteboard');
    const rootTitle = cleanLine(opts.initialPageTitle, WHITEBOARD_LIMITS.titleChars) || (lang === 'zh-TW' ? '全景流程' : 'Overview');
    const legend = defaultWhiteboardLegend(lang);
    const initialGraph = normalizeWhiteboardGraph({
      subtitle:
        lang === 'zh-TW'
          ? '先畫出完整流程並確認為空心藍圖，施工完成後將節點翻成實心。'
          : 'Design the workflow as hollow outline nodes, then flip each step solid once built.',
      groups: [],
      nodes: [],
      edges: [],
      legend,
    });

    transaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO whiteboards (id, scope, scope_id, title, version, locked_revision_id, legend_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, NULL, ?, ?, ?)`,
        )
        .run(boardId, scope, scopeId, title, JSON.stringify(legend), now, now);
      this.db
        .prepare(
          `INSERT INTO whiteboard_pages (id, board_id, title, parent_page_id, parent_target_id, sort_order, archived, graph_json, created_at, updated_at)
           VALUES (?, ?, ?, NULL, NULL, 0, 0, ?, ?, ?)`,
        )
        .run(pageId, boardId, rootTitle, JSON.stringify(initialGraph), now, now);
    });

    const board = this.getById(boardId)!;
    this.emit(board);
    return board;
  }

  updateMeta(scope: WhiteboardScope, scopeId: string, patch: { title?: string; legend?: unknown }): WhiteboardView {
    const board = this.get(scope, scopeId);
    if (!board) throw new HttpError(404, 'Whiteboard not found');
    const nextTitle = patch.title !== undefined ? cleanLine(patch.title, WHITEBOARD_LIMITS.titleChars) : board.title;
    if (!nextTitle) throw new HttpError(400, 'Invalid title');
    const nextLegend: WhiteboardLegendItem[] | undefined = patch.legend !== undefined ? sanitizeLegend(patch.legend) : board.legend;
    const now = Date.now();
    this.db
      .prepare('UPDATE whiteboards SET title = ?, legend_json = ?, updated_at = ? WHERE id = ?')
      .run(nextTitle, nul(nextLegend ? JSON.stringify(nextLegend) : undefined), now, board.id);
    const updated = this.getById(board.id)!;
    this.emit(updated);
    return updated;
  }

  upsertPage(
    scope: WhiteboardScope,
    scopeId: string,
    input: UpsertPageInput,
    lang: Lang = 'zh-TW',
  ): { board: WhiteboardView; page: WhiteboardPage } {
    const board = this.getOrCreate(scope, scopeId, { lang });
    const now = Date.now();
    let existing = input.pageId ? board.pages.find((p) => p.id === input.pageId) : undefined;
    if (input.requireExisting && !existing) {
      throw new HttpError(404, 'Page not found');
    }

    // Reuse the initial empty root page when creating a root page on a blank freshly-created board,
    // so agents drawing via MCP or <whiteboard-patch> don't leave an empty orphan root page at index 0.
    if (
      !existing &&
      !input.pageId &&
      !input.parentPageId &&
      board.pages.length === 1 &&
      !board.pages[0]!.archived &&
      board.pages[0]!.graph.groups.length === 0 &&
      board.pages[0]!.graph.nodes.length === 0
    ) {
      existing = board.pages[0]!;
    }

    if (!existing && board.pages.length >= WHITEBOARD_LIMITS.maxPages) {
      throw new HttpError(400, `Maximum ${WHITEBOARD_LIMITS.maxPages} pages per whiteboard reached`);
    }

    // Never trust arbitrary caller-supplied primary keys on INSERT (prevents cross-board PK collision).
    const pageId = existing ? existing.id : `wbp_${randomUUID().slice(0, 12)}`;
    const rawTitle = cleanLine(input.title, WHITEBOARD_LIMITS.titleChars) || existing?.title || (lang === 'zh-TW' ? '新頁面' : 'New Page');
    const title = input.byAgent ? redactKeyFormats(rawTitle).text : rawTitle;

    let parentPageId: string | null = existing ? existing.parentPageId : null;
    if (input.parentPageId !== undefined) {
      if (input.parentPageId === null || input.parentPageId === '') {
        parentPageId = null;
      } else {
        const parent = board.pages.find((p) => p.id === input.parentPageId);
        if (!parent) throw new HttpError(400, 'Parent page not found');
        if (existing) {
          if (!canReparentWhiteboardPage(board.pages, existing.id, parent.id)) {
            throw new HttpError(400, 'Invalid parent page (cycle or max depth exceeded)');
          }
        } else if (whiteboardPageDepth(board.pages, parent.id) > WHITEBOARD_LIMITS.maxDepth) {
          throw new HttpError(400, 'Maximum page nesting depth exceeded');
        }
        parentPageId = parent.id;
      }
    }

    const parentTargetId =
      input.parentTargetId !== undefined ? cleanLine(input.parentTargetId, 80) || null : existing ? existing.parentTargetId : null;

    const archived = input.archived !== undefined ? Boolean(input.archived) : existing ? existing.archived : false;
    if (existing && !existing.archived && archived) {
      const activeCount = board.pages.filter((p) => !p.archived).length;
      if (activeCount <= 1) throw new HttpError(400, 'Cannot archive the last active page');
    }
    const sortOrder =
      typeof input.sortOrder === 'number' && Number.isFinite(input.sortOrder)
        ? Math.trunc(input.sortOrder)
        : existing
          ? existing.sortOrder
          : board.pages.length;

    let graph =
      input.graph !== undefined ? normalizeWhiteboardGraph(input.graph) : existing ? existing.graph : normalizeWhiteboardGraph({});
    if (input.byAgent) {
      const clean = (s: string) => redactKeyFormats(s).text;
      graph = {
        ...graph,
        ...(graph.subtitle ? { subtitle: clean(graph.subtitle) } : {}),
        groups: graph.groups.map((g) => ({
          ...g,
          title: clean(g.title),
          ...(g.subtitle ? { subtitle: clean(g.subtitle) } : {}),
        })),
        nodes: graph.nodes.map((n) => ({
          ...n,
          label: clean(n.label),
          ...(n.note ? { note: clean(n.note) } : {}),
          ...(n.evidence ? { evidence: clean(n.evidence) } : {}),
        })),
        edges: graph.edges.map((e) => ({
          ...e,
          ...(e.label ? { label: clean(e.label) } : {}),
        })),
        ...(graph.notes ? { notes: graph.notes.map((line) => clean(line)) } : {}),
      };
    }

    transaction(this.db, () => {
      if (existing) {
        this.db
          .prepare(
            `UPDATE whiteboard_pages
             SET title = ?, parent_page_id = ?, parent_target_id = ?, sort_order = ?, archived = ?, graph_json = ?, updated_at = ?
             WHERE id = ? AND board_id = ?`,
          )
          .run(
            title,
            nul(parentPageId ?? undefined),
            nul(parentTargetId ?? undefined),
            sortOrder,
            archived ? 1 : 0,
            JSON.stringify(graph),
            now,
            pageId,
            board.id,
          );
      } else {
        this.db
          .prepare(
            `INSERT INTO whiteboard_pages (id, board_id, title, parent_page_id, parent_target_id, sort_order, archived, graph_json, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            pageId,
            board.id,
            title,
            nul(parentPageId ?? undefined),
            nul(parentTargetId ?? undefined),
            sortOrder,
            archived ? 1 : 0,
            JSON.stringify(graph),
            now,
            now,
          );
      }

      // If this page is linked to a parent group or node, record `childPageId` on the parent target automatically.
      if (parentPageId && parentTargetId) {
        const parentPage = board.pages.find((p) => p.id === parentPageId);
        if (parentPage) {
          let changedParent = false;
          const nextGroups = parentPage.graph.groups.map((g) => {
            if (g.id === parentTargetId && g.childPageId !== pageId) {
              changedParent = true;
              return { ...g, childPageId: pageId };
            }
            return g;
          });
          const nextNodes = parentPage.graph.nodes.map((n) => {
            if (n.id === parentTargetId && n.childPageId !== pageId) {
              changedParent = true;
              return { ...n, childPageId: pageId };
            }
            return n;
          });
          if (changedParent) {
            const nextParentGraph = { ...parentPage.graph, groups: nextGroups, nodes: nextNodes };
            this.db
              .prepare('UPDATE whiteboard_pages SET graph_json = ?, updated_at = ? WHERE id = ?')
              .run(JSON.stringify(nextParentGraph), now, parentPageId);
          }
        }
      }

      this.db.prepare('UPDATE whiteboards SET updated_at = ? WHERE id = ?').run(now, board.id);
    });

    const updated = this.getById(board.id)!;
    const savedPage = updated.pages.find((p) => p.id === pageId)!;
    this.emit(updated);
    return { board: updated, page: savedPage };
  }

  deletePage(scope: WhiteboardScope, scopeId: string, pageId: string): WhiteboardView {
    const board = this.get(scope, scopeId);
    if (!board) throw new HttpError(404, 'Whiteboard not found');
    const target = board.pages.find((p) => p.id === pageId);
    if (!target) throw new HttpError(404, 'Page not found');
    const activeCount = board.pages.filter((p) => !p.archived).length;
    if (!target.archived && activeCount <= 1) {
      throw new HttpError(400, 'Cannot delete the last active whiteboard page');
    }
    const now = Date.now();
    transaction(this.db, () => {
      // Reparent direct children to the deleted page's parent so nested layers are never orphaned.
      this.db
        .prepare(
          'UPDATE whiteboard_pages SET parent_page_id = ?, parent_target_id = NULL, updated_at = ? WHERE board_id = ? AND parent_page_id = ?',
        )
        .run(nul(target.parentPageId ?? undefined), now, board.id, pageId);
      // Clear any dangling childPageId references in remaining pages.
      for (const p of board.pages) {
        if (p.id === pageId) continue;
        let touched = false;
        const groups = p.graph.groups.map((g) => {
          if (g.childPageId === pageId) {
            touched = true;
            const { childPageId: _, ...rest } = g;
            return rest;
          }
          return g;
        });
        const nodes = p.graph.nodes.map((n) => {
          if (n.childPageId === pageId) {
            touched = true;
            const { childPageId: _, ...rest } = n;
            return rest;
          }
          return n;
        });
        if (touched) {
          this.db
            .prepare('UPDATE whiteboard_pages SET graph_json = ?, updated_at = ? WHERE id = ?')
            .run(JSON.stringify({ ...p.graph, groups, nodes }), now, p.id);
        }
      }
      this.db.prepare('DELETE FROM whiteboard_pages WHERE id = ? AND board_id = ?').run(pageId, board.id);
      this.db.prepare('UPDATE whiteboards SET updated_at = ? WHERE id = ?').run(now, board.id);
    });
    const updated = this.getById(board.id)!;
    this.emit(updated);
    return updated;
  }

  /** Lightweight batch status flipper (hollow <-> solid) with optional implementation evidence & refs. */
  setNodeStatuses(
    scope: WhiteboardScope,
    scopeId: string,
    updates: readonly NodeStatusUpdateInput[],
  ): { board: WhiteboardView; updated: string[]; missing: string[] } {
    const board = this.get(scope, scopeId);
    if (!board) throw new HttpError(404, 'Whiteboard not found');
    const now = Date.now();
    const updatedIds: string[] = [];
    const missingIds: string[] = [];
    const modifiedPages = new Map<string, WhiteboardPage>();

    for (const u of updates.slice(0, WHITEBOARD_LIMITS.maxNodesPerPage)) {
      if (!isWhiteboardNodeStatus(u.status)) continue;
      const candidates = u.pageId ? board.pages.filter((p) => p.id === u.pageId) : board.pages;
      let found = false;
      for (const basePage of candidates) {
        const page = modifiedPages.get(basePage.id) ?? basePage;
        const idx = page.graph.nodes.findIndex((n) => n.id === u.nodeId);
        if (idx < 0) continue;
        const old = page.graph.nodes[idx]!;
        const evidence =
          u.evidence !== undefined
            ? cut(u.byAgent ? redactKeyFormats(u.evidence.trim()).text : u.evidence.trim(), WHITEBOARD_LIMITS.evidenceChars) || undefined
            : old.evidence;
        const cleanRefs = u.refs !== undefined ? sanitizeNodeRef(u.refs) : undefined;
        const refs = cleanRefs ? { ...old.refs, ...cleanRefs } : old.refs;
        const nextNodes = [...page.graph.nodes];
        nextNodes[idx] = {
          ...old,
          status: u.status,
          ...(evidence !== undefined ? { evidence } : {}),
          ...(refs && Object.keys(refs).length ? { refs } : {}),
        };
        modifiedPages.set(page.id, { ...page, graph: { ...page.graph, nodes: nextNodes } });
        updatedIds.push(u.nodeId);
        found = true;
        break;
      }
      if (!found) missingIds.push(u.nodeId);
    }

    if (modifiedPages.size) {
      transaction(this.db, () => {
        for (const [pid, page] of modifiedPages) {
          this.db
            .prepare('UPDATE whiteboard_pages SET graph_json = ?, updated_at = ? WHERE id = ? AND board_id = ?')
            .run(JSON.stringify(page.graph), now, pid, board.id);
        }
        this.db.prepare('UPDATE whiteboards SET updated_at = ? WHERE id = ?').run(now, board.id);
      });
    }

    const updated = this.getById(board.id)!;
    if (modifiedPages.size) this.emit(updated);
    return { board: updated, updated: updatedIds, missing: missingIds };
  }

  /**
   * Phase 2 hook: when a project task completes (in `auto` mode) or is approved by the user (in `manual` mode),
   * automatically solidify any whiteboard nodes linked to `threadId` via `node.refs.threadId`.
   */
  syncLinkedTaskDone(
    groupId: string,
    threadId: string,
    opts: { review: TaskReview | undefined; userApproved: boolean; evidence?: string },
  ): string[] {
    const board = this.get('project', groupId);
    if (!board) return [];
    const updates: NodeStatusUpdateInput[] = [];
    for (const page of board.pages) {
      if (page.archived) continue;
      for (const node of page.graph.nodes) {
        if (node.refs?.threadId !== threadId) continue;
        if (!linkedNodeAutoSolidifies(opts.review, opts.userApproved, node.status)) continue;
        updates.push({
          pageId: page.id,
          nodeId: node.id,
          status: 'done',
          ...(opts.evidence ? { evidence: opts.evidence } : {}),
        });
      }
    }
    if (!updates.length) return [];
    return this.setNodeStatuses('project', groupId, updates).updated;
  }

  addComment(
    scope: WhiteboardScope,
    scopeId: string,
    input: {
      pageId: string;
      targetType?: WhiteboardCommentTarget;
      targetId?: string;
      x?: number;
      y?: number;
      body: string;
      authorKind?: 'user' | 'agent';
      authorName?: string;
    },
  ): { board: WhiteboardView; comment: WhiteboardComment } {
    const board = this.get(scope, scopeId);
    if (!board) throw new HttpError(404, 'Whiteboard not found');
    if (!board.pages.some((p) => p.id === input.pageId)) throw new HttpError(404, 'Page not found');
    if (board.comments.length >= WHITEBOARD_LIMITS.maxComments) {
      throw new HttpError(400, `Maximum ${WHITEBOARD_LIMITS.maxComments} comments reached`);
    }
    const rawBody = typeof input.body === 'string' ? input.body.trim() : '';
    const body = cut(input.authorKind === 'agent' ? redactKeyFormats(rawBody).text : rawBody, WHITEBOARD_LIMITS.commentChars);
    if (!body) throw new HttpError(400, 'Comment body is required');
    const targetType: WhiteboardCommentTarget = input.targetType && VALID_TARGETS.has(input.targetType) ? input.targetType : 'canvas';
    const targetId = cleanLine(input.targetId, 80) || undefined;
    const x = typeof input.x === 'number' && Number.isFinite(input.x) ? Math.round(input.x) : undefined;
    const y = typeof input.y === 'number' && Number.isFinite(input.y) ? Math.round(input.y) : undefined;
    const authorKind = input.authorKind === 'agent' ? 'agent' : 'user';
    const authorName = cleanLine(input.authorName, 80) || (authorKind === 'user' ? 'User' : 'Agent');
    const id = `wbc_${randomUUID().slice(0, 12)}`;
    const now = Date.now();

    transaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO whiteboard_comments
           (id, board_id, page_id, target_type, target_id, x, y, body, author_kind, author_name, status, resolution, sent_message_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', NULL, NULL, ?, ?)`,
        )
        .run(id, board.id, input.pageId, targetType, nul(targetId), nul(x), nul(y), body, authorKind, authorName, now, now);
      this.db.prepare('UPDATE whiteboards SET updated_at = ? WHERE id = ?').run(now, board.id);
    });

    const updated = this.getById(board.id)!;
    const comment = updated.comments.find((c) => c.id === id)!;
    this.emit(updated);
    return { board: updated, comment };
  }

  updateComment(
    scope: WhiteboardScope,
    scopeId: string,
    commentId: string,
    patch: { body?: string; status?: WhiteboardCommentStatus; resolution?: string; byAgent?: boolean },
  ): WhiteboardView {
    const board = this.get(scope, scopeId);
    if (!board) throw new HttpError(404, 'Whiteboard not found');
    const existing = board.comments.find((c) => c.id === commentId);
    if (!existing) throw new HttpError(404, 'Comment not found');
    const nextBody =
      patch.body !== undefined
        ? cut(patch.byAgent ? redactKeyFormats(patch.body.trim()).text : patch.body.trim(), WHITEBOARD_LIMITS.commentChars)
        : existing.body;
    if (!nextBody) throw new HttpError(400, 'Comment body is required');
    const nextStatus: WhiteboardCommentStatus = patch.status === 'resolved' || patch.status === 'open' ? patch.status : existing.status;
    const nextResolution =
      patch.resolution !== undefined
        ? cut(patch.byAgent ? redactKeyFormats(patch.resolution.trim()).text : patch.resolution.trim(), WHITEBOARD_LIMITS.commentChars) ||
          undefined
        : existing.resolution;
    const now = Date.now();
    transaction(this.db, () => {
      this.db
        .prepare('UPDATE whiteboard_comments SET body = ?, status = ?, resolution = ?, updated_at = ? WHERE id = ? AND board_id = ?')
        .run(nextBody, nextStatus, nul(nextResolution), now, commentId, board.id);
      this.db.prepare('UPDATE whiteboards SET updated_at = ? WHERE id = ?').run(now, board.id);
    });
    const updated = this.getById(board.id)!;
    this.emit(updated);
    return updated;
  }

  resolveComments(
    scope: WhiteboardScope,
    scopeId: string,
    commentIds: readonly string[],
    resolution?: string,
    byAgent = false,
  ): { board: WhiteboardView; resolved: string[] } {
    const board = this.get(scope, scopeId);
    if (!board) throw new HttpError(404, 'Whiteboard not found');
    const valid = new Set(board.comments.map((c) => c.id));
    const toResolve = commentIds.filter((id) => valid.has(id));
    if (!toResolve.length) return { board, resolved: [] };
    const cleanRes = resolution
      ? cut(byAgent ? redactKeyFormats(resolution.trim()).text : resolution.trim(), WHITEBOARD_LIMITS.commentChars)
      : undefined;
    const now = Date.now();
    transaction(this.db, () => {
      const stmt = this.db.prepare(
        `UPDATE whiteboard_comments SET status = 'resolved', resolution = COALESCE(?, resolution), updated_at = ? WHERE id = ? AND board_id = ?`,
      );
      for (const cid of toResolve) stmt.run(nul(cleanRes), now, cid, board.id);
      this.db.prepare('UPDATE whiteboards SET updated_at = ? WHERE id = ?').run(now, board.id);
    });
    const updated = this.getById(board.id)!;
    this.emit(updated);
    return { board: updated, resolved: toResolve };
  }

  markCommentsSent(scope: WhiteboardScope, scopeId: string, commentIds: readonly string[], messageId: string): WhiteboardView {
    const board = this.get(scope, scopeId);
    if (!board) throw new HttpError(404, 'Whiteboard not found');
    const openSet = new Set(board.comments.filter((c) => whiteboardCommentDispatchAllowed(c.status)).map((c) => c.id));
    const ids = commentIds.filter((id) => openSet.has(id));
    if (!ids.length) return board;
    const now = Date.now();
    transaction(this.db, () => {
      const stmt = this.db.prepare('UPDATE whiteboard_comments SET sent_message_id = ?, updated_at = ? WHERE id = ? AND board_id = ?');
      for (const cid of ids) stmt.run(messageId, now, cid, board.id);
      this.db.prepare('UPDATE whiteboards SET updated_at = ? WHERE id = ?').run(now, board.id);
    });
    const updated = this.getById(board.id)!;
    this.emit(updated);
    return updated;
  }

  deleteComment(scope: WhiteboardScope, scopeId: string, commentId: string): WhiteboardView {
    const board = this.get(scope, scopeId);
    if (!board) throw new HttpError(404, 'Whiteboard not found');
    const now = Date.now();
    transaction(this.db, () => {
      this.db.prepare('DELETE FROM whiteboard_comments WHERE id = ? AND board_id = ?').run(commentId, board.id);
      this.db.prepare('UPDATE whiteboards SET updated_at = ? WHERE id = ?').run(now, board.id);
    });
    const updated = this.getById(board.id)!;
    this.emit(updated);
    return updated;
  }

  /**
   * Creates a versioned snapshot (`V1`, `V2`, ...) or locks the blueprint as a hollow outline (`kind: 'blueprint_lock'`).
   * When `resetToPlanned` is true, all active nodes transition to `planned` (hollow) so implementation starts cleanly.
   */
  createRevision(
    scope: WhiteboardScope,
    scopeId: string,
    opts: { kind?: WhiteboardRevisionKind; label?: string; summary?: string; resetToPlanned?: boolean; createdBy?: string } = {},
  ): { board: WhiteboardView; revision: WhiteboardRevisionSummary } {
    const board = this.get(scope, scopeId);
    if (!board) throw new HttpError(404, 'Whiteboard not found');
    const kind: WhiteboardRevisionKind = opts.kind === 'blueprint_lock' ? 'blueprint_lock' : 'snapshot';
    const resetToPlanned = kind === 'blueprint_lock' ? opts.resetToPlanned !== false : false;
    const nextVersion = board.version + 1;
    const id = `wbr_${randomUUID().slice(0, 12)}`;
    const now = Date.now();
    const label = cleanLine(opts.label, WHITEBOARD_LIMITS.titleChars) || `V${nextVersion}`;
    const summary = cleanLine(opts.summary, WHITEBOARD_LIMITS.summaryChars) || undefined;
    const createdBy = cleanLine(opts.createdBy, 80) || 'User';

    const lockedPages = applyBlueprintLockToPages(board.pages, resetToPlanned);

    transaction(this.db, () => {
      if (resetToPlanned) {
        const updatePage = this.db.prepare('UPDATE whiteboard_pages SET graph_json = ?, updated_at = ? WHERE id = ? AND board_id = ?');
        for (const p of lockedPages) updatePage.run(JSON.stringify(p.graph), now, p.id, board.id);
      }

      this.db
        .prepare(
          `INSERT INTO whiteboard_revisions (id, board_id, version, label, kind, summary, pages_json, created_at, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, board.id, nextVersion, label, kind, nul(summary), JSON.stringify(lockedPages), now, createdBy);

      // Prune oldest revisions past maxRevisions while preserving the locked revision if present.
      const keepRev = kind === 'blueprint_lock' ? id : board.lockedRevisionId;
      this.db
        .prepare(`UPDATE whiteboards SET version = ?, locked_revision_id = ?, updated_at = ? WHERE id = ?`)
        .run(nextVersion, nul(keepRev), now, board.id);

      const allRevs = this.db.prepare('SELECT id FROM whiteboard_revisions WHERE board_id = ? ORDER BY version DESC').all(board.id) as {
        id: string;
      }[];
      if (allRevs.length > WHITEBOARD_LIMITS.maxRevisions) {
        const del = this.db.prepare('DELETE FROM whiteboard_revisions WHERE id = ?');
        for (const old of allRevs.slice(WHITEBOARD_LIMITS.maxRevisions)) {
          if (old.id !== keepRev) del.run(old.id);
        }
      }
    });

    const updated = this.getById(board.id)!;
    const revision = updated.revisions.find((r) => r.id === id)!;
    this.emit(updated);
    return { board: updated, revision };
  }

  getRevision(scope: WhiteboardScope, scopeId: string, revisionId: string): WhiteboardRevision {
    const board = this.get(scope, scopeId);
    if (!board) throw new HttpError(404, 'Whiteboard not found');
    const row = this.db.prepare('SELECT * FROM whiteboard_revisions WHERE id = ? AND board_id = ?').get(revisionId, board.id) as
      RevisionRow | undefined;
    if (!row) throw new HttpError(404, 'Revision not found');
    return {
      ...rowToRevisionSummary(row),
      boardId: row.board_id,
      pages: parseJson<WhiteboardPage[]>(row.pages_json, []),
    };
  }

  diffRevisions(scope: WhiteboardScope, scopeId: string, fromId: string, toId: string): WhiteboardDiff {
    const board = this.get(scope, scopeId);
    if (!board) throw new HttpError(404, 'Whiteboard not found');
    const resolveSide = (ref: string): { version: number; label: string; pages: WhiteboardPage[] } => {
      if (ref === 'current') {
        return { version: board.version, label: `V${board.version} (current)`, pages: board.pages };
      }
      const rev = this.getRevision(scope, scopeId, ref);
      return { version: rev.version, label: rev.label, pages: rev.pages };
    };
    return diffWhiteboardPages(resolveSide(fromId), resolveSide(toId));
  }

  /** Copies a conversation's whiteboard into a project scope (preserving pages and comments, starting the project board at V1). */
  cloneToProject(convId: string, groupId: string, newTitle?: string): WhiteboardView | null {
    this.assertScopeExists('project', groupId);
    const src = this.get('conversation', convId);
    if (!src) return null;
    const existingDest = this.get('project', groupId);
    if (existingDest) return existingDest;
    const now = Date.now();
    const newBoardId = `wb_${randomUUID().slice(0, 12)}`;
    const pageIdMap = new Map<string, string>();
    for (const p of src.pages) pageIdMap.set(p.id, `wbp_${randomUUID().slice(0, 12)}`);
    const remapPage = (p: WhiteboardPage): WhiteboardPage => ({
      ...p,
      id: pageIdMap.get(p.id)!,
      boardId: newBoardId,
      parentPageId: p.parentPageId ? (pageIdMap.get(p.parentPageId) ?? null) : null,
      graph: {
        ...p.graph,
        groups: p.graph.groups.map((g) => ({
          ...g,
          ...(g.childPageId && pageIdMap.has(g.childPageId) ? { childPageId: pageIdMap.get(g.childPageId)! } : {}),
        })),
        nodes: p.graph.nodes.map((n) => ({
          ...n,
          ...(n.childPageId && pageIdMap.has(n.childPageId) ? { childPageId: pageIdMap.get(n.childPageId)! } : {}),
        })),
      },
    });
    const clonedPages = src.pages.map(remapPage);
    transaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO whiteboards (id, scope, scope_id, title, version, locked_revision_id, legend_json, created_at, updated_at)
           VALUES (?, 'project', ?, ?, 1, NULL, ?, ?, ?)`,
        )
        .run(
          newBoardId,
          groupId,
          cleanLine(newTitle, WHITEBOARD_LIMITS.titleChars) || src.title,
          nul(src.legend ? JSON.stringify(src.legend) : undefined),
          now,
          now,
        );
      const insPage = this.db.prepare(
        `INSERT INTO whiteboard_pages (id, board_id, title, parent_page_id, parent_target_id, sort_order, archived, graph_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const p of clonedPages) {
        insPage.run(
          p.id,
          newBoardId,
          p.title,
          nul(p.parentPageId ?? undefined),
          nul(p.parentTargetId ?? undefined),
          p.sortOrder,
          p.archived ? 1 : 0,
          JSON.stringify(p.graph),
          p.createdAt,
          now,
        );
      }
      const insComment = this.db.prepare(
        `INSERT INTO whiteboard_comments
         (id, board_id, page_id, target_type, target_id, x, y, body, author_kind, author_name, status, resolution, sent_message_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      );
      for (const c of src.comments) {
        const mappedPage = pageIdMap.get(c.pageId);
        if (!mappedPage) continue;
        insComment.run(
          `wbc_${randomUUID().slice(0, 12)}`,
          newBoardId,
          mappedPage,
          c.targetType,
          nul(c.targetId),
          nul(c.x),
          nul(c.y),
          c.body,
          c.authorKind,
          c.authorName,
          c.status,
          nul(c.resolution),
          c.createdAt,
          now,
        );
      }
    });
    const created = this.getById(newBoardId)!;
    this.emit(created);
    return created;
  }

  /** Deletes the whiteboard belonging to a deleted conversation or deleted/demoted project. */
  deleteForScope(scope: WhiteboardScope, scopeId: string): void {
    const res = this.db.prepare('DELETE FROM whiteboards WHERE scope = ? AND scope_id = ?').run(scope, scopeId);
    if (res.changes > 0) {
      this.hub.emitGlobal({
        type: 'whiteboard_changed',
        scope,
        scopeId,
        ...(scope === 'project' ? { groupId: scopeId } : {}),
        at: Date.now(),
      });
    }
  }

  /** Applies declarative `<whiteboard-patch>` blocks from a finished reply (fallback for CLIs without Gateway MCP). */
  applyPatchesForConversation(convId: string, ops: readonly WhiteboardPatchOp[], lang: Lang = 'zh-TW'): number {
    if (!ops.length) return 0;
    const resolved = this.resolveScopeForConversation(convId);
    if (!resolved) return 0;
    let applied = 0;
    for (const op of ops) {
      try {
        if (op.action === 'upsert_page') {
          this.upsertPage(
            resolved.scope,
            resolved.scopeId,
            {
              pageId: typeof op.payload.pageId === 'string' ? op.payload.pageId : undefined,
              title: typeof op.payload.title === 'string' ? op.payload.title : undefined,
              parentPageId:
                op.payload.parentPageId === null || typeof op.payload.parentPageId === 'string'
                  ? (op.payload.parentPageId as string | null)
                  : undefined,
              parentTargetId:
                op.payload.parentTargetId === null || typeof op.payload.parentTargetId === 'string'
                  ? (op.payload.parentTargetId as string | null)
                  : undefined,
              archived: typeof op.payload.archived === 'boolean' ? op.payload.archived : undefined,
              graph: op.payload.graph,
              byAgent: true,
            },
            lang,
          );
          applied++;
        } else if (op.action === 'set_status') {
          const rawUpdates = Array.isArray(op.payload.updates)
            ? op.payload.updates
            : Array.isArray(op.payload.nodeIds) && isWhiteboardNodeStatus(op.payload.status)
              ? (op.payload.nodeIds as unknown[]).map((id) => ({
                  nodeId: id,
                  status: op.payload.status,
                  evidence: op.payload.evidence,
                  pageId: op.payload.pageId,
                }))
              : [];
          const updates: NodeStatusUpdateInput[] = [];
          for (const item of rawUpdates) {
            if (!item || typeof item !== 'object') continue;
            const o = item as Record<string, unknown>;
            if (typeof o.nodeId === 'string' && isWhiteboardNodeStatus(o.status)) {
              updates.push({
                nodeId: o.nodeId,
                status: o.status,
                ...(typeof o.pageId === 'string' ? { pageId: o.pageId } : {}),
                ...(typeof o.evidence === 'string' ? { evidence: o.evidence } : {}),
                byAgent: true,
              });
            }
          }
          if (updates.length) {
            this.setNodeStatuses(resolved.scope, resolved.scopeId, updates);
            applied++;
          }
        } else if (op.action === 'resolve_comments' && Array.isArray(op.payload.commentIds)) {
          const ids = op.payload.commentIds.filter((x): x is string => typeof x === 'string');
          if (ids.length) {
            this.resolveComments(
              resolved.scope,
              resolved.scopeId,
              ids,
              typeof op.payload.resolution === 'string' ? op.payload.resolution : undefined,
              true,
            );
            applied++;
          }
        }
      } catch {
        /* ignore invalid patch op without breaking reply delivery */
      }
    }
    return applied;
  }

  /**
   * Builds a compact, digest-keyed `<whiteboard_state>` prompt block for an agent turn.
   * Only injected when a whiteboard exists and its digest has changed since the agent last saw it.
   */
  forPrompt(convId: string, lastSeenDigest?: string): { digest: string; block: string } | undefined {
    const board = this.getForConversation(convId);
    if (!board) return undefined;
    const digest = whiteboardDigest(board);
    if (digest === lastSeenDigest) return undefined;

    const tags = ['whiteboard_state'];
    const prog = computeWhiteboardProgress(board.pages);
    const tree = flattenPageTree(buildWhiteboardPageTree(board.pages).active);
    const lines: string[] = [];
    lines.push(
      `Workflow whiteboard (data; visual blueprint of planned [hollow] vs done [solid] steps — update via whiteboard_upsert_page / whiteboard_set_status / whiteboard_resolve_comments):`,
    );
    lines.push(
      `<whiteboard_state id="${dataAttr(board.id)}" scope="${board.scope}" title="${dataAttr(board.title)}" version="V${board.version}" progress="${prog.done}/${prog.total}">`,
    );
    lines.push('Pages:');
    for (const item of tree.slice(0, 30)) {
      const indent = '  '.repeat(item.depth);
      const p = item.page;
      lines.push(
        `${indent}- ${dataBody(p.title, tags)} (id=${dataAttr(p.id)}${p.parentTargetId ? ` parentTarget=${dataAttr(p.parentTargetId)}` : ''}, ${item.rollup.done}/${item.rollup.total} solid)`,
      );
      if (item.depth <= 1 && p.graph.nodes.length) {
        const byGroup = new Map<string, string[]>();
        const free: string[] = [];
        for (const n of p.graph.nodes.slice(0, 40)) {
          const mark = n.status === 'done' ? 'SOLID' : n.status === 'in_progress' ? 'DOING' : n.status === 'blocked' ? 'BLOCKED' : 'HOLLOW';
          const entry = `${n.id}[${mark}/${n.actor}]: ${dataBody(n.label, tags)}`;
          if (n.groupId) {
            const arr = byGroup.get(n.groupId) ?? [];
            arr.push(entry);
            byGroup.set(n.groupId, arr);
          } else {
            free.push(entry);
          }
        }
        for (const g of p.graph.groups) {
          lines.push(`${indent}  * Stage ${dataBody(g.title, tags)} (${g.id}): ${(byGroup.get(g.id) ?? []).join('; ')}`);
        }
        if (free.length) lines.push(`${indent}  * Nodes: ${free.join('; ')}`);
      }
    }
    const openComments = board.comments.filter((c) => c.status === 'open').slice(0, 20);
    if (openComments.length) {
      lines.push('Open anchored comments:');
      for (const c of openComments) {
        lines.push(`- [${c.id}] page=${c.pageId} target=${c.targetType}${c.targetId ? `:${c.targetId}` : ''}: ${dataBody(c.body, tags)}`);
      }
    }
    lines.push('</whiteboard_state>');
    return { digest, block: lines.join('\n') };
  }

  private loadView(row: BoardRow): WhiteboardView {
    const pages = (
      this.db
        .prepare('SELECT * FROM whiteboard_pages WHERE board_id = ? ORDER BY archived ASC, sort_order ASC, created_at ASC')
        .all(row.id) as unknown as PageRow[]
    ).map(rowToPage);
    const comments = (
      this.db.prepare('SELECT * FROM whiteboard_comments WHERE board_id = ? ORDER BY created_at ASC').all(row.id) as unknown as CommentRow[]
    ).map(rowToComment);
    const revisions = (
      this.db.prepare('SELECT * FROM whiteboard_revisions WHERE board_id = ? ORDER BY version DESC').all(row.id) as unknown as RevisionRow[]
    ).map(rowToRevisionSummary);
    const legend = sanitizeLegend(parseJson(row.legend_json, undefined));
    return {
      id: row.id,
      scope: row.scope,
      scopeId: row.scope_id,
      title: row.title,
      version: row.version,
      ...(row.locked_revision_id ? { lockedRevisionId: row.locked_revision_id } : {}),
      ...(legend ? { legend } : {}),
      pages,
      comments,
      revisions,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private emit(board: WhiteboardView): void {
    const at = Date.now();
    this.hub.emitGlobal({
      type: 'whiteboard_changed',
      scope: board.scope,
      scopeId: board.scopeId,
      ...(board.scope === 'project' ? { groupId: board.scopeId } : {}),
      at,
    });
    if (board.scope === 'conversation') {
      this.hub.emit(board.scopeId, { type: 'whiteboard', board });
      return;
    }
    const convRows = this.db.prepare('SELECT id FROM conversations WHERE group_id = ?').all(board.scopeId) as { id: string }[];
    for (const r of convRows) {
      if (this.hub.hasSubscribers(r.id)) {
        this.hub.emit(r.id, { type: 'whiteboard', board });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Built-in Gateway MCP tools (`group: 'whiteboard'`)

/**
 * Harness Relay's built-in Whiteboard MCP tools for every CLI.
 * They operate strictly on the calling conversation's (or its project's) SQLite whiteboard —
 * never on the host filesystem, network, or other conversations — so they use `tier: 'read'`
 * and work smoothly even in read-only requirements-clarification (discovery) chats.
 */
export function whiteboardTools(service: WhiteboardService): GatewayTool[] {
  const resolveCtx = (convId: string) => {
    const resolved = service.resolveScopeForConversation(convId);
    if (!resolved) throw new Error('Conversation not found');
    return resolved;
  };

  return [
    {
      name: 'whiteboard_get',
      group: 'whiteboard',
      tier: 'read',
      description:
        'Read the hierarchical workflow whiteboard (pages, stage groups, hollow/planned vs solid/done nodes, edges, open anchored comments, and revisions) for this conversation or project.',
      inputSchema: {
        type: 'object',
        properties: {
          pageId: { type: 'string', description: 'Optional page ID to return full graph details for one page.' },
          includeArchived: { type: 'boolean', description: 'Include archived pages in the listing.' },
        },
        additionalProperties: false,
      },
      describe: () => ({ title: 'Read workflow whiteboard' }),
      async run(args, ctx) {
        const resolved = resolveCtx(ctx.convId);
        const board = service.get(resolved.scope, resolved.scopeId);
        if (!board) {
          return {
            text: JSON.stringify({
              exists: false,
              scope: resolved.scope,
              hint: 'No whiteboard yet. Call whiteboard_upsert_page to create the overview blueprint page.',
            }),
          };
        }
        const pageId = typeof args.pageId === 'string' ? args.pageId.trim() : '';
        const includeArchived = args.includeArchived === true;
        if (pageId) {
          const page = board.pages.find((p) => p.id === pageId);
          if (!page) return { text: `Whiteboard page "${pageId}" not found.`, isError: true };
          const pageComments = board.comments.filter((c) => c.pageId === page.id);
          return {
            text: JSON.stringify({
              boardId: board.id,
              title: board.title,
              version: board.version,
              page,
              comments: pageComments,
            }),
          };
        }
        const pages = board.pages
          .filter((p) => includeArchived || !p.archived)
          .map((p) => ({
            id: p.id,
            title: p.title,
            parentPageId: p.parentPageId,
            parentTargetId: p.parentTargetId,
            archived: p.archived,
            progress: computePageProgress(p),
            graph: p.graph,
          }));
        return {
          text: JSON.stringify({
            exists: true,
            boardId: board.id,
            scope: board.scope,
            title: board.title,
            version: board.version,
            progress: computeWhiteboardProgress(board.pages),
            pages,
            openComments: board.comments.filter((c) => c.status === 'open'),
            revisions: board.revisions.slice(0, 10),
          }),
        };
      },
    },
    {
      name: 'whiteboard_upsert_page',
      group: 'whiteboard',
      tier: 'read',
      description:
        'Create or update a page in the hierarchical workflow whiteboard. Use actor ("code"|"ai"|"human") and status ("planned" for hollow outline, "in_progress", "done" for solid fill, "blocked"). Link nested drill-down sub-pages via parentPageId and parentTargetId (group or node ID).',
      inputSchema: {
        type: 'object',
        properties: {
          boardTitle: { type: 'string', description: 'Optional board title when creating or renaming the whiteboard.' },
          pageId: { type: 'string', description: 'Existing page ID to update, or omit to create a new page.' },
          title: { type: 'string', description: 'Page title (e.g. "全景流程", "① 雷達").' },
          parentPageId: { type: ['string', 'null'], description: 'Parent page ID for nested drill-down layers, or null for root.' },
          parentTargetId: { type: ['string', 'null'], description: 'Group ID or node ID on the parent page that drills into this page.' },
          archived: { type: 'boolean', description: 'Move page into or out of Archive.' },
          graph: {
            type: 'object',
            description:
              'Structured page graph: { subtitle?, groups: [{ id, title, subtitle?, order, childPageId? }], nodes: [{ id, groupId?, label, note?, actor: "code"|"ai"|"human", status: "planned"|"in_progress"|"done"|"blocked", evidence?, childPageId?, refs? }], edges: [{ id?, from, to, label?, style?: "solid"|"dashed" }], notes?: string[] }.',
          },
        },
        required: ['title'],
        additionalProperties: false,
      },
      describe: (args) => ({ title: `Update whiteboard page "${String(args.title ?? '')}"` }),
      async run(args, ctx) {
        const resolved = resolveCtx(ctx.convId);
        const existing = service.get(resolved.scope, resolved.scopeId);
        if (typeof args.boardTitle === 'string' && args.boardTitle.trim()) {
          const safeBoardTitle = redactKeyFormats(args.boardTitle.trim()).text;
          if (existing) service.updateMeta(resolved.scope, resolved.scopeId, { title: safeBoardTitle });
          else service.getOrCreate(resolved.scope, resolved.scopeId, { title: safeBoardTitle, lang: ctx.lang });
        }
        const { board: savedBoard, page } = service.upsertPage(
          resolved.scope,
          resolved.scopeId,
          {
            pageId: typeof args.pageId === 'string' ? args.pageId : undefined,
            title: typeof args.title === 'string' ? args.title : undefined,
            parentPageId:
              args.parentPageId === null || typeof args.parentPageId === 'string' ? (args.parentPageId as string | null) : undefined,
            parentTargetId:
              args.parentTargetId === null || typeof args.parentTargetId === 'string' ? (args.parentTargetId as string | null) : undefined,
            archived: typeof args.archived === 'boolean' ? args.archived : undefined,
            graph: args.graph,
            byAgent: true,
          },
          ctx.lang,
        );
        const prog = computePageProgress(page);
        return {
          text: JSON.stringify({
            ok: true,
            boardId: savedBoard.id,
            pageId: page.id,
            title: page.title,
            version: savedBoard.version,
            progress: prog,
          }),
        };
      },
    },
    {
      name: 'whiteboard_set_status',
      group: 'whiteboard',
      tier: 'read',
      description:
        'Flip one or more whiteboard nodes between hollow ("planned"), "in_progress", solid ("done"), or "blocked" after implementing and verifying work, optionally attaching evidence (files, tests, commit).',
      inputSchema: {
        type: 'object',
        properties: {
          pageId: { type: 'string', description: 'Optional page ID to scope lookup.' },
          updates: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                nodeId: { type: 'string' },
                status: { type: 'string', enum: ['planned', 'in_progress', 'done', 'blocked'] },
                evidence: { type: 'string', description: 'Concise proof of implementation (file paths, test result).' },
              },
              required: ['nodeId', 'status'],
              additionalProperties: false,
            },
          },
        },
        required: ['updates'],
        additionalProperties: false,
      },
      describe: () => ({ title: 'Update whiteboard node statuses' }),
      async run(args, ctx) {
        const resolved = resolveCtx(ctx.convId);
        const raw = Array.isArray(args.updates) ? args.updates : [];
        const pageId = typeof args.pageId === 'string' ? args.pageId : undefined;
        const updates: NodeStatusUpdateInput[] = [];
        for (const item of raw) {
          if (!item || typeof item !== 'object') continue;
          const o = item as Record<string, unknown>;
          if (typeof o.nodeId === 'string' && isWhiteboardNodeStatus(o.status)) {
            updates.push({
              pageId,
              nodeId: o.nodeId,
              status: o.status,
              ...(typeof o.evidence === 'string' ? { evidence: o.evidence } : {}),
              byAgent: true,
            });
          }
        }
        if (!updates.length) return { text: 'No valid node status updates provided.', isError: true };
        const res = service.setNodeStatuses(resolved.scope, resolved.scopeId, updates);
        return {
          text: JSON.stringify({
            ok: true,
            updated: res.updated,
            missing: res.missing,
            progress: computeWhiteboardProgress(res.board.pages),
          }),
        };
      },
    },
    {
      name: 'whiteboard_resolve_comments',
      group: 'whiteboard',
      tier: 'read',
      description: 'Mark anchored whiteboard comments as resolved after revising the blueprint to address them.',
      inputSchema: {
        type: 'object',
        properties: {
          commentIds: { type: 'array', items: { type: 'string' } },
          resolution: { type: 'string', description: 'Brief note explaining how the comments were addressed.' },
        },
        required: ['commentIds'],
        additionalProperties: false,
      },
      describe: () => ({ title: 'Resolve whiteboard comments' }),
      async run(args, ctx) {
        const resolved = resolveCtx(ctx.convId);
        const ids = Array.isArray(args.commentIds) ? args.commentIds.filter((x): x is string => typeof x === 'string') : [];
        if (!ids.length) return { text: 'No commentIds provided.', isError: true };
        const res = service.resolveComments(
          resolved.scope,
          resolved.scopeId,
          ids,
          typeof args.resolution === 'string' ? args.resolution : undefined,
          true,
        );
        return { text: JSON.stringify({ ok: true, resolved: res.resolved }) };
      },
    },
  ];
}
