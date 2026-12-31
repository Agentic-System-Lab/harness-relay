import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  WHITEBOARD_ACTORS,
  WHITEBOARD_NODE_STATUSES,
  type ConversationSummary,
  type WhiteboardActor,
  type WhiteboardDiff,
  type WhiteboardNode,
  type WhiteboardNodeDiffKind,
  type WhiteboardNodeStatus,
  type WhiteboardPage,
  type WhiteboardScope,
  type WhiteboardView,
} from '../../shared/types';
import {
  buildWhiteboardPageTree,
  computeChildPageRollup,
  computeWhiteboardProgress,
  defaultWhiteboardLegend,
  exportWhiteboardMarkdown,
  exportWhiteboardPageSvg,
  findChildPage,
  flattenPageTree,
  layoutWhiteboardPage,
  whiteboardNodeFillStyle,
  whiteboardPageAncestors,
} from '../../shared/whiteboard';
import { api } from '../api';
import { useI18n } from '../i18n';
import {
  WHITEBOARD_ZOOM,
  clampWhiteboardZoom,
  downloadSvgAsPng,
  downloadTextFile,
  starterWhiteboardGraph,
  whiteboardFitZoom,
} from '../whiteboard';
import '../whiteboard.css';
import { DialogClose } from './DialogShell';
import { PanelDivider } from './PanelDivider';
import {
  ArrowUpRightIcon,
  ChevronIcon,
  CommentBubbleIcon,
  DownloadIcon,
  ExpandIcon,
  FitViewIcon,
  MinusIcon,
  PlusIcon,
  TrashIcon,
  WhiteboardIcon,
} from './icons';

interface Props {
  scope: WhiteboardScope;
  scopeId: string;
  /** Optional externally-managed live board state (e.g. pushed over ChatView SSE). */
  board?: WhiteboardView | null;
  onBoardChange?: (board: WhiteboardView | null) => void;
  /** Display mode: `'panel'` (side drawer) or `'inline'` (embedded in Project Board). */
  variant?: 'panel' | 'inline';
  /** Optional close callback (shown in side-panel mode). */
  onClose?: () => void;
  /** Optional drag-resize callback for right-hand `.app-preview` side-panel slot. */
  onResize?: (width: number | undefined, final: boolean) => void;
  /** Conversation ID to receive dispatched anchored comments when in conversation scope or project chat. */
  targetConversationId?: string;
  /** Project tasks list (for linking nodes to tasks and sending comments when in project scope). */
  projectThreads?: readonly ConversationSummary[];
  /** Callback after generating a project plan from blueprint or converting a chat whiteboard to a project. */
  onProjectAction?: (result: { kind: 'plan' | 'project'; groupId?: string }) => void;
}

type QuickAddMode = null | 'stage' | 'node' | 'edge' | 'page';

export function WhiteboardPanel({
  scope,
  scopeId,
  board: externalBoard,
  onBoardChange,
  variant = 'panel',
  onClose,
  onResize,
  targetConversationId,
  projectThreads,
  onProjectAction,
}: Props) {
  const { t, lang } = useI18n();
  const w = t.whiteboard;
  const headingId = useId();

  const [localBoard, setLocalBoard] = useState<WhiteboardView | null>(externalBoard ?? null);
  const [loading, setLoading] = useState(externalBoard === undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const board = externalBoard !== undefined ? externalBoard : localBoard;
  const setBoard = useCallback(
    (next: WhiteboardView | null) => {
      setLocalBoard(next);
      onBoardChange?.(next);
    },
    [onBoardChange],
  );

  const refresh = useCallback(async () => {
    try {
      const res = await api.getWhiteboard(scope, scopeId);
      setBoard(res.board);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [scope, scopeId, setBoard]);

  useEffect(() => {
    if (externalBoard !== undefined) {
      setLocalBoard(externalBoard);
      setLoading(false);
      return;
    }
    setLoading(true);
    void refresh();
  }, [scope, scopeId, externalBoard, refresh]);

  // Reset ephemeral UI state when switching to a different whiteboard scope/target.
  useEffect(() => {
    setActivePageId(null);
    setSelectedNodeId(null);
    setActiveDiff(null);
    setQuickAdd(null);
    setCommentTargetNodeId('');
    setCommentDraft('');
    setTreeOpen(false);
    setArchiveOpen(false);
    setExportOpen(false);
    setDiffMenuOpen(false);
    setCommentsOpen(false);
    setToast(null);
    setError(null);
  }, [scope, scopeId]);

  // Auto-dismiss transient toast messages.
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(timer);
  }, [toast]);

  const [activePageId, setActivePageId] = useState<string | null>(null);
  const [treeOpen, setTreeOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [diffMenuOpen, setDiffMenuOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [zoom, setZoom] = useState(1);

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [quickAdd, setQuickAdd] = useState<QuickAddMode>(null);

  // Quick-add form states
  const [qaTitle, setQaTitle] = useState('');
  const [qaGroupId, setQaGroupId] = useState('');
  const [qaActor, setQaActor] = useState<WhiteboardActor>('ai');
  const [qaEdgeFrom, setQaEdgeFrom] = useState('');
  const [qaEdgeTo, setQaEdgeTo] = useState('');
  const [qaEdgeLabel, setQaEdgeLabel] = useState('');
  const [qaEdgeDashed, setQaEdgeDashed] = useState(false);

  // Node inspector form states
  const [editLabel, setEditLabel] = useState('');
  const [editActor, setEditActor] = useState<WhiteboardActor>('ai');
  const [editStatus, setEditStatus] = useState<WhiteboardNodeStatus>('planned');
  const [editNote, setEditNote] = useState('');
  const [editEvidence, setEditEvidence] = useState('');
  const [editThreadId, setEditThreadId] = useState('');

  // Comment composer state
  const [commentDraft, setCommentDraft] = useState('');
  const [commentTargetNodeId, setCommentTargetNodeId] = useState<string>('');

  // Revision diff state (Phase 3)
  const [activeDiff, setActiveDiff] = useState<WhiteboardDiff | null>(null);

  const viewportRef = useRef<HTMLDivElement>(null);
  const panelAsideRef = useRef<HTMLElement>(null);

  const pageTree = useMemo(() => (board ? buildWhiteboardPageTree(board.pages) : null), [board]);
  const flatActive = useMemo(() => (pageTree ? flattenPageTree(pageTree.active) : []), [pageTree]);

  const activePage: WhiteboardPage | undefined = useMemo(() => {
    if (!board) return undefined;
    if (activePageId) {
      const found = board.pages.find((p) => p.id === activePageId);
      if (found) return found;
    }
    return flatActive[0]?.page ?? board.pages[0];
  }, [board, activePageId, flatActive]);

  useEffect(() => {
    if (activePage && activePage.id !== activePageId) setActivePageId(activePage.id);
  }, [activePage, activePageId]);

  // Escape closes popovers / fullscreen cleanly.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (treeOpen) {
        setTreeOpen(false);
        return;
      }
      if (exportOpen) {
        setExportOpen(false);
        return;
      }
      if (diffMenuOpen) {
        setDiffMenuOpen(false);
        return;
      }
      if (selectedNodeId) {
        setSelectedNodeId(null);
        return;
      }
      if (commentsOpen) {
        setCommentsOpen(false);
        return;
      }
      if (fullscreen) setFullscreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [treeOpen, exportOpen, diffMenuOpen, selectedNodeId, commentsOpen, fullscreen]);

  const selectedNode: WhiteboardNode | undefined = useMemo(
    () => (activePage && selectedNodeId ? activePage.graph.nodes.find((n) => n.id === selectedNodeId) : undefined),
    [activePage, selectedNodeId],
  );

  useEffect(() => {
    if (!selectedNode) return;
    setEditLabel(selectedNode.label);
    setEditActor(selectedNode.actor);
    setEditStatus(selectedNode.status);
    setEditNote(selectedNode.note ?? '');
    setEditEvidence(selectedNode.evidence ?? '');
    setEditThreadId(selectedNode.refs?.threadId ?? '');
  }, [selectedNode]);

  const layout = useMemo(() => (activePage ? layoutWhiteboardPage(activePage.graph, 3) : null), [activePage]);
  const progress = useMemo(() => (board ? computeWhiteboardProgress(board.pages) : null), [board]);
  const ancestors = useMemo(() => (board && activePage ? whiteboardPageAncestors(board.pages, activePage.id) : []), [board, activePage]);

  const openComments = useMemo(() => (board ? board.comments.filter((c) => c.status === 'open') : []), [board]);
  const pageComments = useMemo(
    () => (board && activePage ? board.comments.filter((c) => c.pageId === activePage.id) : []),
    [board, activePage],
  );

  const commentsCountByNode = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of pageComments) {
      if (c.status === 'open' && c.targetId) {
        map.set(c.targetId, (map.get(c.targetId) ?? 0) + 1);
      }
    }
    return map;
  }, [pageComments]);

  const diffByNodeId = useMemo(() => {
    const map = new Map<string, WhiteboardNodeDiffKind>();
    if (!activeDiff || !activePage) return map;
    const pd = activeDiff.pages.find((p) => p.pageId === activePage.id);
    if (!pd) return map;
    for (const nd of pd.nodes) map.set(nd.nodeId, nd.kind);
    return map;
  }, [activeDiff, activePage]);

  const removedDiffNodes = useMemo(() => {
    if (!activeDiff || !activePage) return [];
    const pd = activeDiff.pages.find((p) => p.pageId === activePage.id);
    return pd ? pd.nodes.filter((n) => n.kind === 'removed' && n.before) : [];
  }, [activeDiff, activePage]);

  const fitView = useCallback(() => {
    const el = viewportRef.current;
    if (!el || !layout) return;
    setZoom(whiteboardFitZoom(layout.width, layout.height, el.clientWidth, el.clientHeight));
  }, [layout]);

  const handleCreate = async (withStarter: boolean) => {
    setBusy(true);
    setError(null);
    try {
      if (!withStarter) {
        const res = await api.createWhiteboard(scope, scopeId);
        setBoard(res.board);
        setActivePageId(res.board.pages[0]?.id ?? null);
        return;
      }
      const starter = starterWhiteboardGraph(lang);
      const created = await api.createWhiteboard(scope, scopeId, {
        title: starter.title,
        initialPageTitle: starter.rootTitle,
      });
      const rootId = created.board.pages[0]!.id;
      let latest = (await api.updateWhiteboardPage(scope, scopeId, rootId, { title: starter.rootTitle, graph: starter.graph })).board;
      for (const child of starter.childPages) {
        const r = await api.createWhiteboardPage(scope, scopeId, {
          title: child.title,
          parentPageId: rootId,
          parentTargetId: child.targetId,
          graph: child.graph,
        });
        latest = r.board;
      }
      setBoard(latest);
      setActivePageId(rootId);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleLockBlueprint = async () => {
    if (!board) return;
    if (!window.confirm(w.lockBlueprintConfirm)) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.createWhiteboardRevision(scope, scopeId, {
        kind: 'blueprint_lock',
        label: `V${board.version + 1}`,
        resetToPlanned: true,
      });
      setBoard(res.board);
      setActiveDiff(null);
      setToast(`${w.lockBlueprint} (${res.revision.label})`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSnapshot = async () => {
    if (!board) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.createWhiteboardRevision(scope, scopeId, {
        kind: 'snapshot',
        label: `V${board.version + 1}`,
        resetToPlanned: false,
      });
      setBoard(res.board);
      setToast(`${w.saveSnapshot} (${res.revision.label})`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleOpenDiff = async (revId: string) => {
    setDiffMenuOpen(false);
    setBusy(true);
    setError(null);
    try {
      const res = await api.diffWhiteboard(scope, scopeId, revId, 'current');
      setActiveDiff(res.diff);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleQuickAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!board || !activePage) return;
    setBusy(true);
    setError(null);
    try {
      if (quickAdd === 'page') {
        const title = qaTitle.trim();
        if (!title) return;
        const res = await api.createWhiteboardPage(scope, scopeId, {
          title,
          parentPageId: activePage.id,
        });
        setBoard(res.board);
        setActivePageId(res.page.id);
      } else if (quickAdd === 'stage') {
        const title = qaTitle.trim();
        if (!title) return;
        const id = `g_${Date.now().toString(36)}`;
        const nextGraph = {
          ...activePage.graph,
          groups: [...activePage.graph.groups, { id, title, order: activePage.graph.groups.length }],
        };
        const res = await api.updateWhiteboardPage(scope, scopeId, activePage.id, { graph: nextGraph });
        setBoard(res.board);
      } else if (quickAdd === 'node') {
        const label = qaTitle.trim();
        if (!label) return;
        const id = `n_${Date.now().toString(36)}`;
        const groupId = qaGroupId || activePage.graph.groups[0]?.id;
        const nextGraph = {
          ...activePage.graph,
          nodes: [...activePage.graph.nodes, { id, label, actor: qaActor, status: 'planned' as const, ...(groupId ? { groupId } : {}) }],
        };
        const res = await api.updateWhiteboardPage(scope, scopeId, activePage.id, { graph: nextGraph });
        setBoard(res.board);
      } else if (quickAdd === 'edge') {
        if (!qaEdgeFrom || !qaEdgeTo || qaEdgeFrom === qaEdgeTo) return;
        const id = `e_${Date.now().toString(36)}`;
        const nextGraph = {
          ...activePage.graph,
          edges: [
            ...activePage.graph.edges,
            {
              id,
              from: qaEdgeFrom,
              to: qaEdgeTo,
              ...(qaEdgeLabel.trim() ? { label: qaEdgeLabel.trim() } : {}),
              ...(qaEdgeDashed ? { style: 'dashed' as const } : {}),
            },
          ],
        };
        const res = await api.updateWhiteboardPage(scope, scopeId, activePage.id, { graph: nextGraph });
        setBoard(res.board);
      }
      setQuickAdd(null);
      setQaTitle('');
      setQaEdgeLabel('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveNode = async () => {
    if (!board || !activePage || !selectedNode) return;
    setBusy(true);
    setError(null);
    try {
      const nextNodes = activePage.graph.nodes.map((n) => {
        if (n.id !== selectedNode.id) return n;
        const refs = editThreadId ? { ...n.refs, threadId: editThreadId } : n.refs ? { ...n.refs, threadId: undefined } : undefined;
        const cleanedRefs = refs && Object.values(refs).some(Boolean) ? refs : undefined;
        return {
          ...n,
          label: editLabel.trim() || n.label,
          actor: editActor,
          status: editStatus,
          ...(editNote.trim() ? { note: editNote.trim() } : { note: undefined }),
          ...(editEvidence.trim() ? { evidence: editEvidence.trim() } : { evidence: undefined }),
          ...(cleanedRefs ? { refs: cleanedRefs } : { refs: undefined }),
        };
      });
      const res = await api.updateWhiteboardPage(scope, scopeId, activePage.id, {
        graph: { ...activePage.graph, nodes: nextNodes },
      });
      setBoard(res.board);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleQuickFlipStatus = async (nodeId: string, status: WhiteboardNodeStatus) => {
    if (!board || !activePage) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.setWhiteboardNodeStatuses(scope, scopeId, [{ pageId: activePage.id, nodeId, status }]);
      setBoard(res.board);
      if (selectedNodeId === nodeId) setEditStatus(status);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteNode = async () => {
    if (!board || !activePage || !selectedNode) return;
    setBusy(true);
    setError(null);
    try {
      const nextNodes = activePage.graph.nodes.filter((n) => n.id !== selectedNode.id);
      const nextEdges = activePage.graph.edges.filter((e) => e.from !== selectedNode.id && e.to !== selectedNode.id);
      const res = await api.updateWhiteboardPage(scope, scopeId, activePage.id, {
        graph: { ...activePage.graph, nodes: nextNodes, edges: nextEdges },
      });
      setBoard(res.board);
      setSelectedNodeId(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleDrillOrCreateChild = async (targetId: string, targetTitle: string, existingChildId?: string) => {
    if (!board || !activePage) return;
    const existing = findChildPage(board.pages, activePage.id, targetId, existingChildId);
    if (existing) {
      setActivePageId(existing.id);
      setSelectedNodeId(null);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.createWhiteboardPage(scope, scopeId, {
        title: targetTitle,
        parentPageId: activePage.id,
        parentTargetId: targetId,
      });
      setBoard(res.board);
      setActivePageId(res.page.id);
      setSelectedNodeId(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleToggleArchivePage = async (page: WhiteboardPage) => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.updateWhiteboardPage(scope, scopeId, page.id, { archived: !page.archived });
      setBoard(res.board);
      if (page.id === activePage?.id && !page.archived) {
        const nextActive = res.board.pages.find((p) => !p.archived);
        if (nextActive) setActivePageId(nextActive.id);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleDeletePage = async (page: WhiteboardPage) => {
    if (!window.confirm(w.deletePageConfirm(page.title))) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.deleteWhiteboardPage(scope, scopeId, page.id);
      setBoard(res.board);
      if (page.id === activePage?.id) {
        setActivePageId(res.board.pages.find((p) => !p.archived)?.id ?? res.board.pages[0]?.id ?? null);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleAddComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!board || !activePage || !commentDraft.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const targetId = commentTargetNodeId || undefined;
      const res = await api.addWhiteboardComment(scope, scopeId, {
        pageId: activePage.id,
        targetType: targetId ? 'node' : 'canvas',
        ...(targetId ? { targetId } : {}),
        body: commentDraft.trim(),
      });
      setBoard(res.board);
      setCommentDraft('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleSendComments = async () => {
    if (!board || !openComments.length) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.sendWhiteboardComments(scope, scopeId, {
        ...(targetConversationId ? { conversationId: targetConversationId } : {}),
      });
      setBoard(res.board);
      setToast(w.sendCommentsDone(res.sentCount));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handlePlanFromBlueprint = async () => {
    if (scope !== 'project' || !board || !activePage) return;
    setBusy(true);
    setError(null);
    try {
      await api.planProjectFromWhiteboard(scopeId, activePage.id);
      setToast(w.planFromBlueprintDone);
      onProjectAction?.({ kind: 'plan', groupId: scopeId });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleConvertToProject = async () => {
    if (scope !== 'conversation' || !board) return;
    setBusy(true);
    setError(null);
    try {
      const name = (board.title || 'Project').slice(0, 120);
      const goal = (board.pages[0]?.graph.subtitle || board.title || name).slice(0, 4000);
      const group = await api.createGroup(name);
      await api.setTaskGroup(group.id, true, goal, undefined, false, undefined, 'auto', {
        review: 'auto',
        start: 'manual',
      });
      const res = await api.cloneWhiteboardToProject(scopeId, group.id, name);
      setToast(w.toProjectDone);
      onProjectAction?.({ kind: 'project', groupId: res.group.id });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleExport = async (format: 'svg' | 'png' | 'md' | 'json') => {
    setExportOpen(false);
    if (!board || !activePage || !layout) return;
    const isLight = document.documentElement.dataset.theme === 'light';
    const theme = isLight ? 'light' : 'dark';
    const safeName = (board.title || 'whiteboard').replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0, 48) || 'whiteboard';
    try {
      if (format === 'json') {
        downloadTextFile(`${safeName}-v${board.version}.json`, JSON.stringify(board, null, 2), 'application/json');
      } else if (format === 'md') {
        downloadTextFile(`${safeName}-v${board.version}.md`, exportWhiteboardMarkdown(board, lang), 'text/markdown;charset=utf-8');
      } else {
        const svg = exportWhiteboardPageSvg(board, activePage, { theme, lang });
        if (format === 'svg') {
          downloadTextFile(`${safeName}-${activePage.title}.svg`, svg, 'image/svg+xml;charset=utf-8');
        } else {
          await downloadSvgAsPng(`${safeName}-${activePage.title}.png`, svg, layout.width, layout.height);
        }
      }
    } catch (err) {
      setError((err as Error).message);
    }
  };

  // Selected node's child page rollup (Phase 2)
  const selectedChildPage =
    board && activePage && selectedNode ? findChildPage(board.pages, activePage.id, selectedNode.id, selectedNode.childPageId) : undefined;
  const selectedRollup =
    board && selectedChildPage && selectedNode ? computeChildPageRollup(board.pages, selectedChildPage.id, selectedNode.status) : undefined;

  const content = (
    <section className={`wb-panel ${variant}`} aria-labelledby={headingId} data-testid="whiteboard-panel">
      <header className="wb-head">
        <div className="wb-head-left">
          <WhiteboardIcon size={16} />
          <h2 id={headingId} className="wb-title">
            {board ? board.title : w.panelTitle}
          </h2>
          {board && <span className="wb-version-pill">{w.versionLabel(board.version)}</span>}
          {progress && progress.total > 0 && <span className="wb-progress-pill">{w.progressSummary(progress.done, progress.total)}</span>}
        </div>
        <div className="wb-head-actions">
          {board && (
            <>
              <button
                type="button"
                className="ghost small-button"
                disabled={busy}
                title={w.lockBlueprintHint}
                onClick={handleLockBlueprint}
              >
                {w.lockBlueprint}
              </button>
              <button type="button" className="ghost small-button" disabled={busy} onClick={handleSaveSnapshot}>
                {w.saveSnapshot}
              </button>
              {board.revisions.length > 0 && (
                <div style={{ position: 'relative' }}>
                  <button
                    type="button"
                    className={`ghost small-button ${activeDiff ? 'on' : ''}`}
                    aria-expanded={diffMenuOpen}
                    onClick={() => setDiffMenuOpen((v) => !v)}
                  >
                    {w.diffLabel}
                  </button>
                  {diffMenuOpen && (
                    <div className="wb-tree-menu" style={{ left: 'auto', right: 0 }}>
                      <div className="wb-tree-scroll">
                        {activeDiff && (
                          <button
                            type="button"
                            className="wb-tree-row"
                            onClick={() => {
                              setActiveDiff(null);
                              setDiffMenuOpen(false);
                            }}
                          >
                            {w.diffOff}
                          </button>
                        )}
                        {board.revisions.map((rev) => (
                          <button key={rev.id} type="button" className="wb-tree-row" onClick={() => handleOpenDiff(rev.id)}>
                            <span className="wb-tree-row-title">
                              {rev.label} {rev.kind === 'blueprint_lock' ? '◯' : '●'}
                            </span>
                            <span className="wb-tree-row-prog">
                              {rev.doneCount}/{rev.nodeCount}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
              <div style={{ position: 'relative' }}>
                <button type="button" className="ghost small-button" aria-expanded={exportOpen} onClick={() => setExportOpen((v) => !v)}>
                  <DownloadIcon size={14} />
                  <span>{w.exportMenu}</span>
                </button>
                {exportOpen && (
                  <div className="wb-tree-menu" style={{ left: 'auto', right: 0, width: 170 }}>
                    <div className="wb-tree-scroll">
                      <button type="button" className="wb-tree-row" onClick={() => handleExport('svg')}>
                        {w.exportSvg}
                      </button>
                      <button type="button" className="wb-tree-row" onClick={() => handleExport('png')}>
                        {w.exportPng}
                      </button>
                      <button type="button" className="wb-tree-row" onClick={() => handleExport('md')}>
                        {w.exportMarkdown}
                      </button>
                      <button type="button" className="wb-tree-row" onClick={() => handleExport('json')}>
                        {w.exportJson}
                      </button>
                    </div>
                  </div>
                )}
              </div>
              {!fullscreen && (
                <button
                  type="button"
                  className="ghost small-button wb-icon-btn"
                  aria-label={w.fullscreen}
                  title={w.fullscreen}
                  onClick={() => setFullscreen(true)}
                >
                  <ExpandIcon size={14} />
                </button>
              )}
            </>
          )}
          {onClose && !fullscreen && <DialogClose onClick={onClose} label={w.close} />}
          {fullscreen && <DialogClose onClick={() => setFullscreen(false)} label={w.exitFullscreen} />}
        </div>
      </header>

      {error && (
        <div className="wb-error" role="alert">
          {error}
        </div>
      )}
      {toast && (
        <div className="wb-toast" role="status">
          {toast}
        </div>
      )}

      {loading ? (
        <div className="wb-empty">
          <p>…</p>
        </div>
      ) : !board ? (
        <div className="wb-empty">
          <WhiteboardIcon size={32} />
          <h3>{w.emptyTitle}</h3>
          <p>{w.emptyDesc}</p>
          <div className="wb-empty-actions">
            <button type="button" className="primary small-button" disabled={busy} onClick={() => handleCreate(true)}>
              {busy ? w.creating : w.createStarter}
            </button>
            <button type="button" className="ghost small-button" disabled={busy} onClick={() => handleCreate(false)}>
              {w.createBlank}
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Sub-toolbar: Hierarchical page tree + breadcrumbs + quick tools */}
          <div className="wb-subbar">
            <div className="wb-subbar-left">
              <button
                type="button"
                className="wb-page-trigger"
                aria-expanded={treeOpen}
                aria-label={w.pagesTreeAria}
                data-testid="wb-page-switcher"
                onClick={() => setTreeOpen((v) => !v)}
              >
                <span className="wb-page-count">{pageTree?.totalActiveCount ?? 0}</span>
                <span className="wb-page-trigger-title">{activePage?.title ?? ''}</span>
                <span style={{ display: 'inline-flex', transform: treeOpen ? 'rotate(90deg)' : undefined, transition: 'transform 120ms' }}>
                  <ChevronIcon size={13} />
                </span>
              </button>

              {treeOpen && pageTree && (
                <div className="wb-tree-menu" role="dialog" aria-label={w.pagesTreeAria} data-testid="wb-page-tree">
                  <div className="wb-tree-scroll">
                    {flatActive.map((item) => (
                      <div key={item.page.id} className="wb-tree-row-wrap">
                        <button
                          type="button"
                          className={`wb-tree-row${item.page.id === activePage?.id ? ' active' : ''}`}
                          style={{ paddingLeft: 8 + item.depth * 16 }}
                          onClick={() => {
                            setActivePageId(item.page.id);
                            setSelectedNodeId(null);
                            setTreeOpen(false);
                          }}
                        >
                          <span className="wb-tree-row-title">{item.page.title}</span>
                          {item.rollup.total > 0 && (
                            <span className="wb-tree-row-prog">
                              {item.rollup.done}/{item.rollup.total}
                            </span>
                          )}
                        </button>
                        {flatActive.length > 1 && (
                          <button
                            type="button"
                            className="ghost small-button"
                            title={w.archivePage}
                            aria-label={`${w.archivePage}: ${item.page.title}`}
                            onClick={() => handleToggleArchivePage(item.page)}
                          >
                            ×
                          </button>
                        )}
                      </div>
                    ))}

                    {pageTree.archived.length > 0 && (
                      <div className="wb-tree-archive-head">
                        <button type="button" className="wb-tree-row" onClick={() => setArchiveOpen((v) => !v)}>
                          <span
                            style={{
                              display: 'inline-flex',
                              transform: archiveOpen ? 'rotate(90deg)' : undefined,
                              transition: 'transform 120ms',
                            }}
                          >
                            <ChevronIcon size={12} />
                          </span>
                          <span className="wb-tree-row-title">
                            {w.archivedGroup} ({pageTree.archived.length})
                          </span>
                        </button>
                        {archiveOpen &&
                          pageTree.archived.map((p) => (
                            <div key={p.id} className="wb-tree-row-wrap">
                              <button
                                type="button"
                                className="wb-tree-row"
                                style={{ paddingLeft: 24, opacity: 0.78 }}
                                onClick={() => {
                                  setActivePageId(p.id);
                                  setTreeOpen(false);
                                }}
                              >
                                <span className="wb-tree-row-title">{p.title}</span>
                              </button>
                              <button
                                type="button"
                                className="ghost small-button"
                                title={w.unarchivePage}
                                onClick={() => handleToggleArchivePage(p)}
                              >
                                ↺
                              </button>
                              <button type="button" className="ghost small-button" title={w.deletePage} onClick={() => handleDeletePage(p)}>
                                <TrashIcon size={12} />
                              </button>
                            </div>
                          ))}
                      </div>
                    )}
                  </div>
                  <div className="wb-tree-foot">
                    <button
                      type="button"
                      className="ghost small-button"
                      style={{ width: '100%' }}
                      onClick={() => {
                        setTreeOpen(false);
                        setQuickAdd('page');
                        setQaTitle('');
                      }}
                    >
                      <PlusIcon size={13} />
                      <span>{w.addPage}</span>
                    </button>
                  </div>
                </div>
              )}

              {ancestors.length > 1 && (
                <nav className="wb-breadcrumbs" aria-label="Breadcrumb">
                  {ancestors.map((p, idx) => (
                    <span key={p.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      {idx > 0 && <span aria-hidden="true">›</span>}
                      <button
                        type="button"
                        onClick={() => {
                          setActivePageId(p.id);
                          setSelectedNodeId(null);
                        }}
                      >
                        {p.title}
                      </button>
                    </span>
                  ))}
                </nav>
              )}
            </div>

            <div className="wb-subbar-right">
              <button
                type="button"
                className="ghost small-button"
                onClick={() => {
                  setQuickAdd((q) => (q === 'stage' ? null : 'stage'));
                  setQaTitle('');
                }}
              >
                {w.addStage}
              </button>
              <button
                type="button"
                className="ghost small-button"
                onClick={() => {
                  setQuickAdd((q) => (q === 'node' ? null : 'node'));
                  setQaTitle('');
                  setQaGroupId(activePage?.graph.groups[0]?.id ?? '');
                }}
              >
                {w.addNode}
              </button>
              <button
                type="button"
                className="ghost small-button"
                onClick={() => {
                  setQuickAdd((q) => (q === 'edge' ? null : 'edge'));
                  const first = activePage?.graph.groups[0]?.id ?? activePage?.graph.nodes[0]?.id ?? '';
                  const second = activePage?.graph.groups[1]?.id ?? activePage?.graph.nodes[1]?.id ?? '';
                  setQaEdgeFrom(first);
                  setQaEdgeTo(second);
                  setQaEdgeLabel('');
                  setQaEdgeDashed(false);
                }}
              >
                {w.addEdge}
              </button>
              {scope === 'project' && (
                <button type="button" className="ghost small-button" disabled={busy} onClick={handlePlanFromBlueprint}>
                  {w.planFromBlueprint}
                </button>
              )}
              {scope === 'conversation' && (
                <button type="button" className="ghost small-button" disabled={busy} onClick={handleConvertToProject}>
                  {w.toProject}
                </button>
              )}
              <div className="wb-zoom-group">
                <button
                  type="button"
                  className="ghost small-button wb-icon-btn"
                  aria-label={w.zoomOut}
                  disabled={zoom <= WHITEBOARD_ZOOM.min}
                  onClick={() => setZoom((z) => clampWhiteboardZoom(z - WHITEBOARD_ZOOM.step))}
                >
                  <MinusIcon size={14} />
                </button>
                <button type="button" className="ghost small-button" onClick={() => setZoom(1)}>
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  type="button"
                  className="ghost small-button wb-icon-btn"
                  aria-label={w.zoomIn}
                  disabled={zoom >= WHITEBOARD_ZOOM.max}
                  onClick={() => setZoom((z) => clampWhiteboardZoom(z + WHITEBOARD_ZOOM.step))}
                >
                  <PlusIcon size={14} />
                </button>
                <button type="button" className="ghost small-button wb-icon-btn" aria-label={w.zoomFit} title={w.zoomFit} onClick={fitView}>
                  <FitViewIcon size={14} />
                </button>
              </div>
            </div>
          </div>

          {/* Quick-add strip */}
          {quickAdd && activePage && (
            <form className="wb-quick-form" onSubmit={handleQuickAddSubmit}>
              {quickAdd === 'page' && (
                <input value={qaTitle} onChange={(e) => setQaTitle(e.target.value)} placeholder={w.newPageTitlePlaceholder} autoFocus />
              )}
              {quickAdd === 'stage' && (
                <input value={qaTitle} onChange={(e) => setQaTitle(e.target.value)} placeholder={w.stageTitlePlaceholder} autoFocus />
              )}
              {quickAdd === 'node' && (
                <>
                  <input value={qaTitle} onChange={(e) => setQaTitle(e.target.value)} placeholder={w.nodeLabelPlaceholder} autoFocus />
                  {activePage.graph.groups.length > 0 && (
                    <select value={qaGroupId} onChange={(e) => setQaGroupId(e.target.value)}>
                      <option value="">—</option>
                      {activePage.graph.groups.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.title}
                        </option>
                      ))}
                    </select>
                  )}
                  <select value={qaActor} onChange={(e) => setQaActor(e.target.value as WhiteboardActor)}>
                    {WHITEBOARD_ACTORS.map((a) => (
                      <option key={a} value={a}>
                        {w.actors[a]}
                      </option>
                    ))}
                  </select>
                </>
              )}
              {quickAdd === 'edge' && (
                <>
                  <select aria-label={w.edgeFromLabel} value={qaEdgeFrom} onChange={(e) => setQaEdgeFrom(e.target.value)}>
                    {activePage.graph.groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.title}
                      </option>
                    ))}
                    {activePage.graph.nodes.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.label}
                      </option>
                    ))}
                  </select>
                  <span aria-hidden="true">→</span>
                  <select aria-label={w.edgeToLabel} value={qaEdgeTo} onChange={(e) => setQaEdgeTo(e.target.value)}>
                    {activePage.graph.groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.title}
                      </option>
                    ))}
                    {activePage.graph.nodes.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.label}
                      </option>
                    ))}
                  </select>
                  <input value={qaEdgeLabel} onChange={(e) => setQaEdgeLabel(e.target.value)} placeholder={w.edgeLabelPlaceholder} />
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
                    <input type="checkbox" checked={qaEdgeDashed} onChange={(e) => setQaEdgeDashed(e.target.checked)} />
                    <span>{w.edgeDashed}</span>
                  </label>
                </>
              )}
              <button type="submit" className="primary small-button" disabled={busy}>
                {w.inspectorSave}
              </button>
              <button type="button" className="ghost small-button" onClick={() => setQuickAdd(null)}>
                ×
              </button>
            </form>
          )}

          {/* Active Diff Bar */}
          {activeDiff && (
            <div className="wb-diff-bar" data-testid="wb-diff-bar">
              <div>
                <strong>{w.diffCompareWith(activeDiff.fromLabel, activeDiff.toLabel)}</strong>
                {' · '}
                <span>
                  {w.diffSummary({
                    solidified: activeDiff.summary.solidifiedNodes,
                    added: activeDiff.summary.addedNodes,
                    removed: activeDiff.summary.removedNodes,
                    reopened: activeDiff.summary.reopenedNodes,
                    changed: activeDiff.summary.changedNodes,
                  })}
                </span>
              </div>
              <button type="button" className="ghost small-button" onClick={() => setActiveDiff(null)}>
                {w.diffOff}
              </button>
            </div>
          )}

          {/* Main Canvas + Side Inspector / Comments */}
          <div className="wb-body">
            <div className="wb-viewport" ref={viewportRef}>
              {activePage && layout && (
                <div
                  className="wb-canvas-scaler"
                  style={{
                    width: layout.width,
                    height: layout.height,
                    transform: `scale(${zoom})`,
                  }}
                >
                  {/* Page Title, Subtitle & Legend */}
                  <div className="wb-canvas-header">
                    <h3 className="wb-canvas-title">{activePage.title}</h3>
                    {activePage.graph.subtitle && <p className="wb-canvas-subtitle">{activePage.graph.subtitle}</p>}
                    <div className="wb-legend">
                      {(activePage.graph.legend ?? board.legend ?? defaultWhiteboardLegend(lang)).map((item) => (
                        <span key={item.actor} className={`wb-legend-actor actor-${item.actor}`}>
                          {item.label}
                        </span>
                      ))}
                      <span className="wb-legend-key">{w.legendSolidHollow}</span>
                    </div>
                  </div>

                  {/* SVG Edges */}
                  <svg className="wb-edges-svg" width={layout.width} height={layout.height} aria-hidden="true">
                    <defs>
                      <marker
                        id={`wb-arr-${headingId}`}
                        viewBox="0 0 10 10"
                        refX="8"
                        refY="5"
                        markerWidth="6"
                        markerHeight="6"
                        orient="auto-start-reverse"
                      >
                        <path d="M 0 1 L 8 5 L 0 9 z" fill="var(--wb-edge)" />
                      </marker>
                    </defs>
                    {layout.edges.map((le) => (
                      <g key={le.edge.id}>
                        <path
                          d={le.path}
                          className={`wb-edge-path${le.edge.style === 'dashed' || le.isFeedback ? ' dashed' : ''}`}
                          markerEnd={`url(#wb-arr-${headingId})`}
                        />
                        {le.edge.label && (
                          <>
                            <rect
                              x={le.labelX - Math.max(24, le.edge.label.length * 5.5 + 8)}
                              y={le.labelY - 10}
                              width={Math.max(48, le.edge.label.length * 11 + 16)}
                              height={16}
                              rx={4}
                              className="wb-edge-label-bg"
                            />
                            <text x={le.labelX} y={le.labelY + 2} textAnchor="middle" className="wb-edge-label">
                              {le.edge.label}
                            </text>
                          </>
                        )}
                      </g>
                    ))}
                  </svg>

                  {/* Stage Group Containers */}
                  {activePage.graph.groups.map((group) => {
                    const box = layout.groupBoxes.get(group.id);
                    if (!box) return null;
                    const childPage = findChildPage(board.pages, activePage.id, group.id, group.childPageId);
                    const rollup = childPage ? computeChildPageRollup(board.pages, childPage.id) : null;
                    return (
                      <div key={group.id} className="wb-group" style={{ left: box.x, top: box.y, width: box.w, height: box.h }}>
                        <div className="wb-group-head">
                          <span className="wb-group-title" title={group.title}>
                            {group.title}
                          </span>
                          <button
                            type="button"
                            className={`wb-group-drill${childPage ? ' has-child' : ''}`}
                            title={childPage ? w.drillDown : w.createChildPage}
                            onClick={() => handleDrillOrCreateChild(group.id, group.title, group.childPageId)}
                          >
                            {rollup ? `${rollup.done}/${rollup.total}` : '+'}
                            <ArrowUpRightIcon size={11} />
                          </button>
                        </div>
                      </div>
                    );
                  })}

                  {/* Empty page hint */}
                  {activePage.graph.groups.length === 0 && activePage.graph.nodes.length === 0 && (
                    <div
                      style={{
                        position: 'absolute',
                        top: 150,
                        left: 36,
                        maxWidth: 460,
                        color: 'var(--wb-muted)',
                        fontSize: 13.5,
                      }}
                    >
                      {w.emptyPageHint}
                    </div>
                  )}

                  {/* Node Cards */}
                  {activePage.graph.nodes.map((node) => {
                    const box = layout.nodeBoxes.get(node.id);
                    if (!box) return null;
                    const fillStyle = whiteboardNodeFillStyle(node.status);
                    const childPage = findChildPage(board.pages, activePage.id, node.id, node.childPageId);
                    const rollup = childPage ? computeChildPageRollup(board.pages, childPage.id, node.status) : null;
                    const commentCount = commentsCountByNode.get(node.id) ?? 0;
                    const diffKind = diffByNodeId.get(node.id);
                    return (
                      <button
                        key={node.id}
                        type="button"
                        data-wb-node={node.id}
                        data-wb-status={node.status}
                        data-wb-fill={fillStyle}
                        className={`wb-node fill-${fillStyle} actor-${node.actor}${selectedNodeId === node.id ? ' selected' : ''}`}
                        style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
                        title={`${node.label} · ${w.actors[node.actor]} · ${w.statuses[node.status]}`}
                        onClick={() => {
                          setSelectedNodeId((cur) => (cur === node.id ? null : node.id));
                          setCommentsOpen(false);
                        }}
                        onDoubleClick={() => {
                          if (childPage) {
                            setActivePageId(childPage.id);
                            setSelectedNodeId(null);
                          }
                        }}
                      >
                        <span className="wb-node-label">{node.label}</span>
                        {(commentCount > 0 || rollup || (diffKind && diffKind !== 'unchanged')) && (
                          <span className="wb-node-badges">
                            {diffKind && diffKind !== 'unchanged' && (
                              <span className={`wb-node-badge diff-${diffKind}`}>{w.diffBadges[diffKind]}</span>
                            )}
                            {rollup && (
                              <span className="wb-node-badge child">
                                {rollup.done}/{rollup.total} ↗
                              </span>
                            )}
                            {commentCount > 0 && <span className="wb-node-badge comment">{commentCount}</span>}
                          </span>
                        )}
                      </button>
                    );
                  })}

                  {/* Removed nodes from Diff */}
                  {removedDiffNodes.length > 0 && (
                    <div className="wb-removed-strip" style={{ top: layout.notesY - 26 }}>
                      {removedDiffNodes.map((nd) => (
                        <span key={nd.nodeId} className="wb-removed-chip">
                          {w.diffBadges.removed}: {nd.before!.label}
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Canvas Bottom Notes */}
                  {activePage.graph.notes && activePage.graph.notes.length > 0 && (
                    <div className="wb-canvas-notes" style={{ top: layout.notesY }}>
                      {activePage.graph.notes.map((line, i) => (
                        <p key={i}>{line}</p>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Floating Comment Bubble */}
              {!commentsOpen && (
                <button
                  type="button"
                  className="wb-comment-fab"
                  aria-label={w.commentsTitle}
                  title={w.commentsOpenCount(openComments.length)}
                  data-testid="wb-comments-fab"
                  onClick={() => {
                    setSelectedNodeId(null);
                    setCommentsOpen(true);
                  }}
                >
                  <CommentBubbleIcon size={18} />
                  {openComments.length > 0 && <span className="wb-comment-fab-count">{openComments.length}</span>}
                </button>
              )}
            </div>

            {/* Node Inspector Sheet */}
            {selectedNode && activePage && (
              <aside className="wb-side-sheet" aria-label={w.inspectorTitle} data-testid="wb-node-inspector">
                <div className="wb-sheet-head">
                  <h3>{w.inspectorTitle}</h3>
                  <DialogClose onClick={() => setSelectedNodeId(null)} label={w.close} />
                </div>
                <div className="wb-sheet-body">
                  {selectedRollup?.suggestSolid && (
                    <div className="wb-rollup-callout">
                      <span>{w.rollupSuggestSolid(selectedRollup.done, selectedRollup.total)}</span>
                      <button
                        type="button"
                        className="primary small-button"
                        disabled={busy}
                        onClick={() => handleQuickFlipStatus(selectedNode.id, 'done')}
                      >
                        {w.rollupFlipSolid}
                      </button>
                    </div>
                  )}

                  <div className="wb-field">
                    <label>{w.inspectorStatus}</label>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                      {WHITEBOARD_NODE_STATUSES.map((st) => (
                        <button
                          key={st}
                          type="button"
                          className={`small-button ${editStatus === st ? 'primary' : 'ghost'}`}
                          disabled={busy}
                          onClick={() => handleQuickFlipStatus(selectedNode.id, st)}
                        >
                          {w.statuses[st]}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="wb-field">
                    <label htmlFor={`wb-lbl-${headingId}`}>{w.inspectorLabel}</label>
                    <input id={`wb-lbl-${headingId}`} value={editLabel} onChange={(e) => setEditLabel(e.target.value)} />
                  </div>

                  <div className="wb-field">
                    <label htmlFor={`wb-act-${headingId}`}>{w.inspectorActor}</label>
                    <select id={`wb-act-${headingId}`} value={editActor} onChange={(e) => setEditActor(e.target.value as WhiteboardActor)}>
                      {WHITEBOARD_ACTORS.map((a) => (
                        <option key={a} value={a}>
                          {w.actors[a]}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="wb-field">
                    <label htmlFor={`wb-note-${headingId}`}>{w.inspectorNote}</label>
                    <textarea id={`wb-note-${headingId}`} rows={2} value={editNote} onChange={(e) => setEditNote(e.target.value)} />
                  </div>

                  <div className="wb-field">
                    <label htmlFor={`wb-ev-${headingId}`}>{w.inspectorEvidence}</label>
                    <input id={`wb-ev-${headingId}`} value={editEvidence} onChange={(e) => setEditEvidence(e.target.value)} />
                  </div>

                  {scope === 'project' && projectThreads && projectThreads.length > 0 && (
                    <div className="wb-field">
                      <label htmlFor={`wb-th-${headingId}`}>{w.inspectorLinkedTask}</label>
                      <select id={`wb-th-${headingId}`} value={editThreadId} onChange={(e) => setEditThreadId(e.target.value)}>
                        <option value="">{w.inspectorNoTask}</option>
                        {projectThreads.map((th) => (
                          <option key={th.id} value={th.id}>
                            {th.title}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="ghost small-button"
                      onClick={() => handleDrillOrCreateChild(selectedNode.id, selectedNode.label, selectedNode.childPageId)}
                    >
                      {selectedChildPage ? w.drillDown : w.createChildPage}
                    </button>
                    <button
                      type="button"
                      className="ghost small-button"
                      onClick={() => {
                        setCommentTargetNodeId(selectedNode.id);
                        setSelectedNodeId(null);
                        setCommentsOpen(true);
                      }}
                    >
                      {w.commentAdd}
                    </button>
                  </div>
                </div>
                <div className="wb-sheet-foot">
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <button type="button" className="ghost small-button danger" disabled={busy} onClick={handleDeleteNode}>
                      {w.inspectorDelete}
                    </button>
                    <button type="button" className="primary small-button" disabled={busy} onClick={handleSaveNode}>
                      {w.inspectorSave}
                    </button>
                  </div>
                </div>
              </aside>
            )}

            {/* Anchored Comments Drawer */}
            {commentsOpen && activePage && (
              <aside className="wb-side-sheet" aria-label={w.commentsTitle} data-testid="wb-comments-drawer">
                <div className="wb-sheet-head">
                  <h3>
                    {w.commentsTitle} ({openComments.length})
                  </h3>
                  <DialogClose onClick={() => setCommentsOpen(false)} label={w.close} />
                </div>
                <div className="wb-sheet-body">
                  <form onSubmit={handleAddComment} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <select value={commentTargetNodeId} onChange={(e) => setCommentTargetNodeId(e.target.value)}>
                      <option value="">{w.commentTargetCanvas}</option>
                      {activePage.graph.nodes.map((n) => (
                        <option key={n.id} value={n.id}>
                          {n.label}
                        </option>
                      ))}
                    </select>
                    <textarea
                      rows={2}
                      value={commentDraft}
                      onChange={(e) => setCommentDraft(e.target.value)}
                      placeholder={w.commentPlaceholder}
                    />
                    <button type="submit" className="primary small-button" disabled={busy || !commentDraft.trim()}>
                      {w.commentAdd}
                    </button>
                  </form>

                  {board.comments.length === 0 ? (
                    <p style={{ fontSize: 12.5, color: 'var(--muted)' }}>{w.commentsEmpty}</p>
                  ) : (
                    board.comments.map((cm) => {
                      const cmPage = board.pages.find((p) => p.id === cm.pageId);
                      const targetNode = cm.targetId ? cmPage?.graph.nodes.find((n) => n.id === cm.targetId) : undefined;
                      return (
                        <div key={cm.id} className={`wb-comment-card${cm.status === 'resolved' ? ' resolved' : ''}`}>
                          <div className="wb-comment-meta">
                            <span>
                              {cmPage?.title ?? ''}
                              {targetNode ? ` · ${targetNode.label}` : ''}
                            </span>
                            {cm.sentMessageId && <span>{w.commentSentBadge}</span>}
                          </div>
                          <div>{cm.body}</div>
                          {cm.resolution && <div style={{ fontSize: 11.5, color: 'var(--ok)' }}>✓ {cm.resolution}</div>}
                          <div className="wb-comment-actions">
                            <button
                              type="button"
                              className="ghost small-button"
                              disabled={busy}
                              onClick={async () => {
                                setBusy(true);
                                setError(null);
                                try {
                                  const res = await api.updateWhiteboardComment(scope, scopeId, cm.id, {
                                    status: cm.status === 'open' ? 'resolved' : 'open',
                                  });
                                  setBoard(res.board);
                                } catch (err) {
                                  setError((err as Error).message);
                                } finally {
                                  setBusy(false);
                                }
                              }}
                            >
                              {cm.status === 'open' ? w.commentResolve : w.commentReopen}
                            </button>
                            <button
                              type="button"
                              className="ghost small-button"
                              disabled={busy}
                              onClick={async () => {
                                setBusy(true);
                                setError(null);
                                try {
                                  const res = await api.deleteWhiteboardComment(scope, scopeId, cm.id);
                                  setBoard(res.board);
                                } catch (err) {
                                  setError((err as Error).message);
                                } finally {
                                  setBusy(false);
                                }
                              }}
                            >
                              {w.commentDelete}
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
                {openComments.length > 0 && (
                  <div className="wb-sheet-foot">
                    <button
                      type="button"
                      className="primary small-button"
                      disabled={busy}
                      onClick={handleSendComments}
                      data-testid="wb-send-comments"
                    >
                      {busy ? w.sendingComments : w.sendComments(openComments.length)}
                    </button>
                  </div>
                )}
              </aside>
            )}
          </div>
        </>
      )}
    </section>
  );

  if (fullscreen) {
    return createPortal(<div className="wb-fullscreen-backdrop">{content}</div>, document.body);
  }

  if (variant === 'panel' && onResize) {
    return (
      <>
        <PanelDivider panel={panelAsideRef} onResize={onResize} label={t.appPreview.resize} title={t.appPreview.resizeTitle} />
        <aside ref={panelAsideRef} className="app-preview whiteboard-side-panel" aria-label={w.panelTitle}>
          {content}
        </aside>
      </>
    );
  }

  return content;
}
