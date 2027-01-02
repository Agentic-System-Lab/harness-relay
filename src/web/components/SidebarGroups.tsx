import type { DraftAppStatus } from '../draftAppStatus';
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import type {
  ConversationGroup,
  ConversationSummary,
  PinnedItemRef,
  SidebarDragKind,
  SidebarDropEdge,
  SidebarDropZone,
} from '../../shared/types';
import { GROUP_LIMITS } from '../../shared/types';
import {
  applyReorder,
  parsePinnedRefKey,
  pinnedRefKey,
  reorderByDrop,
  sidebarCanStepMove,
  sidebarDropAction,
  stepReorder,
} from '../../shared/sidebarOrder';
import { api } from '../api';
import { navigate, type Route } from '../App';
import { useI18n, useT } from '../i18n';
import { scheduleTrouble, sidebarScheduleTitle } from '../schedule';
import {
  DRAG_GROUP_TYPE,
  DRAG_PINNED_TYPE,
  DRAG_PROJECT_TYPE,
  DRAG_TYPE,
  MAX_INDENT,
  OTHER_KEY,
  descendants,
  familyIds,
  familySizes,
  foldedNow,
  groupPinnedAt,
  groupSections,
  groupStatus,
  moveFamily,
  pinnedAt,
  pinnedItems,
  readCollapsedBranches,
  readCollapsedGroups,
  readExpandedPinnedGroups,
  revealIn,
  sectionKey,
  settleMoves,
  undoMoves,
  writeCollapsedBranches,
  writeCollapsedGroups,
  writeExpandedPinnedGroups,
  type ConvNode,
  type GroupSection,
  type PendingPins,
  type PinnedEntry,
} from '../sidebar';
import type { ConvStatus } from '../locales/zh-TW';
import { convStatus, relativeTime, statusLabel } from '../util';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  BoardIcon,
  BranchIcon,
  ChevronIcon,
  ClockIcon,
  FolderIcon,
  FolderPlusIcon,
  MeetingIcon,
  MoreIcon,
  OfficeIcon,
  PencilIcon,
  PinIcon,
  PlusIcon,
  ShareIcon,
  TrashIcon,
} from './icons';
import { MenuButton, type MenuItem } from './MenuButton';
import { DeleteGroupDialog, TaskGroupDialog, TaskMoveDialog } from './TaskDialogs';
import { taskMove, type TaskMove } from '../taskGroups';
import { Logo, LogoSpinner } from './Logo';
import { MemberDots } from './MemberDots';

interface Props {
  appStatus: DraftAppStatus;
  onBranch: (id: string, title: string) => void;
  route: Route;
  conversations: ConversationSummary[];
  pins: PendingPins;
  onPin: (id: string, pinned: boolean) => void;
  groupPins: PendingPins;
  onPinGroup: (id: string, pinned: boolean) => void;
  groups: ConversationGroup[];
  seen: Record<string, number>;
  /** Groups or conversations changed: load them again. */
  onChanged: () => void | Promise<void>;
  onDelete: (c: ConversationSummary) => void;
  /** Chats deleted with their group or project: one that is open closes. */
  onDeletedChats: (ids: string[]) => void;
  /** The lead agent's suggestions for the groups (once there are conversations to organize). */
  onOrganize?: () => void;
}

type ActiveDrag =
  | { kind: 'conversation'; convId: string; treeId: string; fromSection: string; fromIsProject: boolean }
  | { kind: 'pinned-conv'; convId: string; pinKey: string; fromSection: string; fromIsProject: boolean }
  | { kind: 'pinned-group'; groupId: string; pinKey: string }
  | { kind: 'project'; groupId: string }
  | { kind: 'group'; groupId: string };

type ReorderDrop =
  | { scope: 'pinned'; targetKey: string; edge: SidebarDropEdge }
  | { scope: 'projects'; targetId: string; edge: SidebarDropEdge }
  | { scope: 'groups'; targetId: string; edge: SidebarDropEdge }
  | { scope: 'conversations'; sectionKey: string; targetTreeId: string; edge: SidebarDropEdge };

/** Computes whether the pointer is in the top half (`before`) or bottom half (`after`) of an element. */
function dropEdgeOf(e: DragEvent<HTMLElement>): SidebarDropEdge {
  const rect = e.currentTarget.getBoundingClientRect();
  return e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
}

/** A live (non-deleted) conversation id inside a family tree, for `PUT /api/conversations/order`. */
function liveIdOfTree(node: ConvNode): string | undefined {
  if (node.conv) return node.conv.id;
  return descendants(node)[0]?.id;
}

/**
 * The new group's name field, which takes the place of the entire New chat row (both New chat and ▾),
 * leaving Search in place below: Enter creates the group, Escape or × closes it.
 */
export function NewGroupBox({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => input.current?.focus(), []);

  const save = async () => {
    const value = name.trim();
    if (busy || !value) return;
    setBusy(true);
    try {
      await api.createGroup(value);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
      input.current?.focus();
      return;
    }
    onCreated();
    onClose();
  };

  return (
    <form
      className="sidebar-new-group"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="sidebar-field">
        <FolderPlusIcon size={16} />
        <input
          ref={input}
          value={name}
          maxLength={GROUP_LIMITS.maxName}
          placeholder={t.sidebar.groupName}
          aria-label={t.sidebar.groupName}
          aria-invalid={error ? true : undefined}
          enterKeyHint="done"
          disabled={busy}
          onChange={(e) => {
            setName(e.target.value);
            setError('');
          }}
          onKeyDown={(e) => {
            // Escape ends an IME composition first (Safari: keyCode 229), not the field.
            if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault();
              onClose();
            }
          }}
        />
        <button type="button" className="icon-button" onClick={onClose} aria-label={t.common.cancel} title={t.common.cancel}>
          ×
        </button>
      </div>
      {error && (
        <p className="group-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

/** A field for a group's name: Enter saves, Escape cancels, leaving it saves what was typed (or cancels when empty). */
function GroupNameField({
  initial = '',
  onSave,
  onCancel,
}: {
  initial?: string;
  /** Resolves with an error message, or nothing when saved. */
  onSave: (name: string) => Promise<string | undefined>;
  onCancel: () => void;
}) {
  const t = useT();
  const [name, setName] = useState(initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (busy) return;
    const value = name.trim();
    if (!value || value === initial) return onCancel();
    setBusy(true);
    const err = await onSave(value);
    setBusy(false);
    if (err) setError(err);
  };

  return (
    <form
      className="group-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <input
        autoFocus
        value={name}
        maxLength={GROUP_LIMITS.maxName}
        placeholder={t.sidebar.groupName}
        aria-label={t.sidebar.groupName}
        aria-invalid={error ? true : undefined}
        enterKeyHint="done"
        onChange={(e) => {
          setName(e.target.value);
          setError('');
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            onCancel();
          }
        }}
        onBlur={() => {
          if (!error) void save();
        }}
      />
      {error && (
        <p className="group-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

/**
 * The conversations in their sections (design 8.4, 10.6, 10.8), each always there: the pinned ones first
 * (chats, projects, and groups, each also staying in its own section), then the projects (task groups), each
 * name opening its board, then the user's groups, then "Chats". A group or project with no conversations takes
 * one line. In a group, each conversation branched from another is under it, and a family of them moves as one.
 * Projects, groups, conversations within a section, and pinned items can all be dragged to reorder (or moved
 * via Move up / Move down in their ⋯ menu on touch/keyboard).
 */
export function SidebarGroups({
  appStatus,
  route,
  conversations,
  pins,
  onPin,
  groupPins,
  onPinGroup,
  groups,
  seen,
  onChanged,
  onDelete,
  onDeletedChats,
  onBranch,
  onOrganize,
}: Props) {
  const { t, lang } = useI18n();
  const [collapsed, setCollapsed] = useState(readCollapsedGroups);
  const [folded, setFolded] = useState(readCollapsedBranches);
  const [expandedPinned, setExpandedPinned] = useState(readExpandedPinnedGroups);
  /** Moves not yet reported back by the server, so the conversation does not jump back meanwhile. */
  const [moves, setMoves] = useState<Record<string, string | null>>({});
  /** Optimistic drag/menu reorders while waiting for the server to confirm. */
  const [pendingProjectOrder, setPendingProjectOrder] = useState<string[] | undefined>(undefined);
  const [pendingGroupOrder, setPendingGroupOrder] = useState<string[] | undefined>(undefined);
  const [pendingPinnedOrder, setPendingPinnedOrder] = useState<PinnedItemRef[] | undefined>(undefined);
  const [pendingConvOrders, setPendingConvOrders] = useState<Record<string, string[]>>({});
  const dragRef = useRef<ActiveDrag | null>(null);
  const [drag, setDrag] = useState<ActiveDrag | null>(null);
  /** The section a conversation is dragged over (for cross-group move). */
  const [over, setOver] = useState<string | null>(null);
  /** The insertion line indicator while dragging to reorder within a scope. */
  const [reorderDrop, setReorderDrop] = useState<ReorderDrop | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; inPinned: boolean } | null>(null);
  /** A move into or out of a task group, waiting for the user to confirm its warning. */
  const [warning, setWarning] = useState<TaskMove | null>(null);
  /** The group being made a task group (its dialog open). */
  const [making, setMaking] = useState<ConversationGroup | null>(null);
  /** The group or project being deleted: its dialog asks whether its chats go too. */
  const [removing, setRemoving] = useState<ConversationGroup | null>(null);
  /** The row whose ⋯ menu is open: its buttons stay shown meanwhile. */
  const [menuFor, setMenuFor] = useState<string | null>(null);

  useEffect(() => setMoves((m) => settleMoves(m, conversations)), [conversations]);

  const startDrag = (next: ActiveDrag) => {
    dragRef.current = next;
    setDrag(next);
  };
  const endDrag = () => {
    dragRef.current = null;
    setDrag(null);
    setOver(null);
    setReorderDrop(null);
  };

  // A project made since the sidebar was drawn (here, on the home page, from a group's ⋯): the list goes back
  // to its top, where it is listed first. Not for the ones there at its first drawing.
  const knownProjects = useRef<Set<string> | null>(null);
  const listTop = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const ids = groups.filter((g) => g.task).map((g) => g.id);
    const known = knownProjects.current;
    knownProjects.current = new Set(ids);
    const list = listTop.current?.closest('.conv-list');
    // A frame later: Safari keeps what is in view where it was as the new row goes in above it (scroll
    // anchoring), and that step stops a smooth scroll started in the same frame, the list left where it was.
    if (list && known && ids.some((id) => !known.has(id))) requestAnimationFrame(() => list.scrollTo({ top: 0, behavior: 'smooth' }));
  }, [groups]);

  // The conversation opened is in view: hidden branches that hold it open, once, when it is listed
  // (a new branch is listed a moment after it opens).
  const openId = route.page === 'chat' ? route.id : null;
  const revealed = useRef<string | null>(null);
  useEffect(() => {
    if (!openId || revealed.current === openId || !conversations.some((c) => c.id === openId)) return;
    revealed.current = openId;
    const next = revealIn(folded, conversations, openId);
    if (next === folded) return;
    setFolded(next);
    writeCollapsedBranches(next);
    // Not on `folded`: hiding them again while it is open is up to the user.
  }, [openId, conversations]);

  const toggle = (key: string) => {
    const next = new Set(collapsed);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setCollapsed(next);
    writeCollapsedGroups(next);
  };

  const togglePinnedGroup = (groupId: string) => {
    const next = new Set(expandedPinned);
    if (next.has(groupId)) next.delete(groupId);
    else next.add(groupId);
    setExpandedPinned(next);
    writeExpandedPinnedGroups(next);
  };

  const fold = (id: string) => {
    // Nodes gone from the sidebar are forgotten meanwhile.
    const next = foldedNow(folded, conversations);
    if (folded.has(id)) next.delete(id);
    else next.add(id);
    setFolded(next);
    writeCollapsedBranches(next);
  };

  const sections = groupSections(conversations, groups, moves, pendingConvOrders);
  const sectionByGroupId = new Map(sections.filter((s) => s.group).map((s) => [s.group!.id, s]));
  /** The group each conversation shows in (its family's). */
  const shownIn = new Map(sections.flatMap((s) => s.conversations.map((c) => [c.id, s.group?.id ?? null] as const)));
  /** The top-level tree id each conversation belongs to (for dragging any member of a family). */
  const treeOf = new Map<string, string>();
  for (const s of sections) {
    for (const tree of s.trees) {
      if (tree.conv) treeOf.set(tree.conv.id, tree.id);
      for (const d of descendants(tree)) treeOf.set(d.id, tree.id);
    }
  }

  /**
   * The server moves the conversation's whole family; so does the sidebar until it hears back. A move into
   * or out of a task group waits for the user to confirm its warning first (`confirmed`).
   */
  const move = async (convId: string, groupId: string | null, confirmed = false) => {
    if (!shownIn.has(convId) || shownIn.get(convId) === groupId) return;
    const task = taskMove(conversations, groups, convId, shownIn.get(convId) ?? null, groupId);
    if (task && !confirmed) {
      setWarning(task);
      return;
    }
    const before = moves;
    const { ids } = moveFamily(before, conversations, convId, groupId);
    setMoves((m) => moveFamily(m, conversations, convId, groupId).moves);
    try {
      await api.moveToGroup(convId, groupId, Boolean(task));
    } catch (e) {
      setMoves((m) => undoMoves(m, ids, before));
      alert(t.sidebar.moveFailed((e as Error).message));
    }
    await onChanged();
  };

  const reorderSeq = useRef({ projects: 0, groups: 0, pinned: 0, convs: new Map<string, number>() });

  const reorderProjects = async (nextIds: string[]) => {
    const seq = ++reorderSeq.current.projects;
    setPendingProjectOrder(nextIds);
    try {
      await api.reorderGroups('project', nextIds);
      await onChanged();
    } catch (e) {
      alert(t.sidebar.reorderFailed((e as Error).message));
    } finally {
      if (reorderSeq.current.projects === seq) setPendingProjectOrder(undefined);
    }
  };

  const reorderPlainGroups = async (nextIds: string[]) => {
    const seq = ++reorderSeq.current.groups;
    setPendingGroupOrder(nextIds);
    try {
      await api.reorderGroups('group', nextIds);
      await onChanged();
    } catch (e) {
      alert(t.sidebar.reorderFailed((e as Error).message));
    } finally {
      if (reorderSeq.current.groups === seq) setPendingGroupOrder(undefined);
    }
  };

  const reorderPinnedList = async (nextRefs: PinnedItemRef[]) => {
    const seq = ++reorderSeq.current.pinned;
    setPendingPinnedOrder(nextRefs);
    try {
      await api.reorderPinned(nextRefs);
      await onChanged();
    } catch (e) {
      alert(t.sidebar.reorderFailed((e as Error).message));
    } finally {
      if (reorderSeq.current.pinned === seq) setPendingPinnedOrder(undefined);
    }
  };

  const reorderSectionConversations = async (section: GroupSection, nextTreeIds: string[]) => {
    const key = sectionKey(section);
    const treeById = new Map(section.trees.map((tree) => [tree.id, tree]));
    const liveIds = nextTreeIds.map((id) => {
      const tree = treeById.get(id);
      return tree ? liveIdOfTree(tree) : undefined;
    });
    const validLiveIds = liveIds.filter((id): id is string => Boolean(id));
    if (validLiveIds.length < 2) return;
    const seq = (reorderSeq.current.convs.get(key) ?? 0) + 1;
    reorderSeq.current.convs.set(key, seq);
    setPendingConvOrders((prev) => ({ ...prev, [key]: nextTreeIds }));
    try {
      await api.reorderConversations(section.group?.id ?? null, validLiveIds);
      await onChanged();
    } catch (e) {
      alert(t.sidebar.reorderFailed((e as Error).message));
    } finally {
      if (reorderSeq.current.convs.get(key) === seq) {
        setPendingConvOrders(({ [key]: _done, ...rest }) => rest);
      }
    }
  };

  const rename = async (group: ConversationGroup, name: string) => {
    try {
      await api.renameGroup(group.id, name);
    } catch (e) {
      return (e as Error).message;
    }
    setRenaming(null);
    await onChanged();
  };

  /** A project made a plain group again, as on its board: asked first, its cards and messages deleted. */
  const turnPlain = async (group: ConversationGroup) => {
    if (!confirm(t.taskGroup.confirmTurnBack(group.name))) return;
    try {
      await api.setTaskGroup(group.id, false);
    } catch (e) {
      alert(t.taskGroup.failed((e as Error).message));
    }
    await onChanged();
  };

  const pinned = pinnedItems(conversations, groups, pins, groupPins, pendingPinnedOrder);
  const pinnedKeys = pinned.map((e) => pinnedRefKey({ kind: e.kind, id: e.id }));

  const rawProjects = sections.filter((s) => s.group?.task);
  const projects = pendingProjectOrder
    ? applyReorder(
        rawProjects.map((s) => s.group!.id),
        pendingProjectOrder,
      ).map((id) => rawProjects.find((s) => s.group!.id === id)!)
    : rawProjects;
  const projectIds = projects.map((s) => s.group!.id);

  const rawPlain = sections.filter((s) => s.group && !s.group.task);
  const plain = pendingGroupOrder
    ? applyReorder(
        rawPlain.map((s) => s.group!.id),
        pendingGroupOrder,
      ).map((id) => rawPlain.find((s) => s.group!.id === id)!)
    : rawPlain;
  const plainIds = plain.map((s) => s.group!.id);

  const other = sections.find((s) => !s.group)!;

  /** The conversation family being dragged (for dimming while dragging). */
  const draggingConvId = drag?.kind === 'conversation' || drag?.kind === 'pinned-conv' ? drag.convId : null;
  const draggingFamily = new Set(draggingConvId ? familyIds(conversations, draggingConvId) : []);
  const sizes = familySizes(conversations);

  /** Infer active drag kind even if synthetic DnD fired without React state update yet. */
  const dragKindOf = (e: DragEvent): SidebarDragKind | undefined => {
    if (dragRef.current) return dragRef.current.kind;
    const types = e.dataTransfer.types;
    if (types.includes(DRAG_PROJECT_TYPE)) return 'project';
    if (types.includes(DRAG_GROUP_TYPE)) return 'group';
    if (types.includes(DRAG_PINNED_TYPE)) return types.includes(DRAG_TYPE) ? 'pinned-conv' : 'pinned-group';
    if (types.includes(DRAG_TYPE)) return 'conversation';
    return undefined;
  };

  /** Cross-group conversation drop + project/group reorder drop on a section (`Projects`, `Groups`, or `Chats`). */
  const sectionDropProps = (section: GroupSection) => {
    const key = sectionKey(section);
    const zone: SidebarDropZone = section.group ? (section.group.task ? 'projects' : 'groups') : 'chats';
    return {
      onDragOver: (e: DragEvent<HTMLElement>) => {
        const kind = dragKindOf(e);
        if (!kind) return;
        const active = dragRef.current;
        const sameSection = (active?.kind === 'conversation' || active?.kind === 'pinned-conv') && active.fromSection === key;
        const involvesProject =
          zone === 'projects' || Boolean((active?.kind === 'conversation' || active?.kind === 'pinned-conv') && active.fromIsProject);
        const outcome = sidebarDropAction(kind, zone, sameSection, involvesProject);
        if (outcome === 'reorder-projects' && section.group) {
          if (active?.kind === 'project' && active.groupId === section.group.id) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          const edge = dropEdgeOf(e);
          setOver(null);
          setReorderDrop((cur) =>
            cur?.scope === 'projects' && cur.targetId === section.group!.id && cur.edge === edge
              ? cur
              : { scope: 'projects', targetId: section.group!.id, edge },
          );
          return;
        }
        if (outcome === 'reorder-groups' && section.group) {
          if (active?.kind === 'group' && active.groupId === section.group.id) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          const edge = dropEdgeOf(e);
          setOver(null);
          setReorderDrop((cur) =>
            cur?.scope === 'groups' && cur.targetId === section.group!.id && cur.edge === edge
              ? cur
              : { scope: 'groups', targetId: section.group!.id, edge },
          );
          return;
        }
        if (outcome === 'reorder-conversations') {
          setReorderDrop((cur) => (cur?.scope === 'conversations' && cur.sectionKey === key ? null : cur));
          return;
        }
        if (outcome === 'move-group' || outcome === 'confirm-project-move') {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          setReorderDrop(null);
          if (over !== key) setOver(key);
        }
      },
      onDragLeave: (e: DragEvent<HTMLElement>) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setOver((k) => (k === key ? null : k));
          setReorderDrop((cur) => {
            if (!cur) return null;
            if ((cur.scope === 'projects' || cur.scope === 'groups') && cur.targetId === section.group?.id) return null;
            if (cur.scope === 'conversations' && cur.sectionKey === key) return null;
            return cur;
          });
        }
      },
      onDrop: (e: DragEvent<HTMLElement>) => {
        const kind = dragKindOf(e);
        if (!kind) return;
        const active = dragRef.current;
        const sameSection = (active?.kind === 'conversation' || active?.kind === 'pinned-conv') && active.fromSection === key;
        const involvesProject =
          zone === 'projects' || Boolean((active?.kind === 'conversation' || active?.kind === 'pinned-conv') && active.fromIsProject);
        const outcome = sidebarDropAction(kind, zone, sameSection, involvesProject);
        if (outcome === 'reorder-projects' && section.group) {
          e.preventDefault();
          e.stopPropagation();
          const draggedId = active?.kind === 'project' ? active.groupId : e.dataTransfer.getData(DRAG_PROJECT_TYPE);
          const edge = dropEdgeOf(e);
          endDrag();
          const next = reorderByDrop(projectIds, draggedId, section.group.id, edge);
          if (next) void reorderProjects(next);
          return;
        }
        if (outcome === 'reorder-groups' && section.group) {
          e.preventDefault();
          e.stopPropagation();
          const draggedId = active?.kind === 'group' ? active.groupId : e.dataTransfer.getData(DRAG_GROUP_TYPE);
          const edge = dropEdgeOf(e);
          endDrag();
          const next = reorderByDrop(plainIds, draggedId, section.group.id, edge);
          if (next) void reorderPlainGroups(next);
          return;
        }
        if (outcome === 'move-group' || outcome === 'confirm-project-move') {
          e.preventDefault();
          e.stopPropagation();
          const convId =
            active?.kind === 'conversation' || active?.kind === 'pinned-conv' ? active.convId : e.dataTransfer.getData(DRAG_TYPE);
          endDrag();
          if (convId) void move(convId, section.group?.id ?? null);
        }
      },
    };
  };

  /** The button that shows or hides what was branched from a conversation, with how many there are. */
  const foldButton = (node: ConvNode) => {
    if (!node.children.length) return null;
    const below = descendants(node);
    const hidden = folded.has(node.id);
    const status = hidden ? groupStatus(below, seen) : undefined;
    const action = hidden ? t.sidebar.showBranches(below.length) : t.sidebar.hideBranches(below.length);
    // The dot is a picture: its meaning is said in words too.
    const label = status ? `${action} · ${t.sidebar.status[status]}` : action;
    return (
      <button
        type="button"
        className={`conv-fold ${hidden ? '' : 'open'}`}
        aria-expanded={!hidden}
        aria-label={label}
        title={label}
        onClick={() => fold(node.id)}
      >
        <BranchIcon size={12} />
        <span className="conv-fold-count">{below.length}</span>
        {status && <StatusDot status={status} />}
      </button>
    );
  };

  /** Where a conversation can be moved to, from its ⋯ menu: the projects, the groups, then Chats. */
  const destinations = (c: ConversationSummary): MenuItem[] => {
    const current = shownIn.get(c.id) ?? null;
    const to = (id: string | null) => () => void move(c.id, id);
    return [
      ...projects.map(({ group: g }) => ({
        key: g!.id,
        label: g!.name,
        icon: <BoardIcon size={15} />,
        checked: current === g!.id,
        onSelect: to(g!.id),
      })),
      ...plain.map(({ group: g }) => ({
        key: g!.id,
        label: g!.name,
        icon: <FolderIcon size={15} />,
        checked: current === g!.id,
        onSelect: to(g!.id),
      })),
      { key: '__other', label: t.sidebar.otherGroup, icon: <FolderIcon size={15} />, checked: current === null, onSelect: to(null) },
    ];
  };

  /** Reorder menu items (`Move up` / `Move down`) for touch and keyboard accessibility when 2+ items exist. */
  const stepItems = (index: number, length: number, onStep: (dir: 'up' | 'down') => void): MenuItem[] => {
    const out: MenuItem[] = [];
    if (sidebarCanStepMove(index, length, 'up')) {
      out.push({ key: 'move-up', label: t.sidebar.moveUp, icon: <ArrowUpIcon size={14} />, onSelect: () => onStep('up') });
    }
    if (sidebarCanStepMove(index, length, 'down')) {
      out.push({ key: 'move-down', label: t.sidebar.moveDown, icon: <ArrowDownIcon size={14} />, onSelect: () => onStep('down') });
    }
    return out;
  };

  /**
   * A conversation's row: in its group, under the one it was branched from (`node`, `depth`), or on its
   * own among the pinned ones (`inPinned`).
   */
  const conversationRow = (
    c: ConversationSummary,
    node: ConvNode | undefined,
    depth: number,
    options?: {
      inPinned?: boolean;
      pinnedIndex?: number;
      section?: GroupSection;
      treeIndex?: number;
      treeId?: string;
      menuKeyPrefix?: string;
    },
  ) => {
    const active = route.page === 'chat' && route.id === c.id;
    const s = convStatus(c, seen[c.id]);
    const isPinned = pinnedAt(c, pins) !== undefined;
    const pinLabel = isPinned ? t.sidebar.unpin(c.title) : t.sidebar.pin(c.title);
    const family = sizes.get(c.id) ?? 1;
    const inPinned = Boolean(options?.inPinned);
    const pinKey = pinnedRefKey({ kind: 'conversation', id: c.id });
    const rowMenuKey = options?.menuKeyPrefix ? `${options.menuKeyPrefix}${c.id}` : c.id;

    let reorderMenu: MenuItem[] = [];
    if (inPinned && options?.pinnedIndex !== undefined) {
      reorderMenu = stepItems(options.pinnedIndex, pinned.length, (dir) => {
        const nextKeys = stepReorder(pinnedKeys, pinKey, dir);
        if (!nextKeys) return;
        const nextRefs = nextKeys.map(parsePinnedRefKey).filter((r): r is PinnedItemRef => Boolean(r));
        void reorderPinnedList(nextRefs);
      });
    } else if (!inPinned && options?.section && options.treeIndex !== undefined && (options.treeId ?? node?.id)) {
      const sec = options.section;
      const targetTreeId = options.treeId ?? node!.id;
      const treeIds = sec.trees.map((tr) => tr.id);
      reorderMenu = stepItems(options.treeIndex, treeIds.length, (dir) => {
        const next = stepReorder(treeIds, targetTreeId, dir);
        if (next) void reorderSectionConversations(sec, next);
      });
    }

    const items: MenuItem[] = [
      {
        key: 'pin',
        label: isPinned ? t.sidebar.unpinShort : t.sidebar.pinShort,
        icon: <PinIcon size={14} upright={isPinned} />,
        disabled: c.id in pins,
        onSelect: () => onPin(c.id, !isPinned),
      },
      { key: 'branch', label: t.branchDialog.open, icon: <BranchIcon size={15} />, onSelect: () => onBranch(c.id, c.title) },
      ...(groups.length > 0
        ? [
            {
              key: 'move',
              label: t.sidebar.moveToMenu,
              hint: family > 1 ? t.taskGroup.familyNote(family) : undefined,
              icon: <FolderIcon size={15} />,
              submenu: destinations(c),
            },
          ]
        : []),
      ...reorderMenu,
      {
        key: 'delete',
        label: t.sidebar.deleteConversation,
        icon: <TrashIcon size={15} />,
        danger: true,
        divider: true,
        onSelect: () => onDelete(c),
      },
    ];

    const fromGroupId = shownIn.get(c.id) ?? null;
    const fromSecKey = fromGroupId ?? OTHER_KEY;
    const fromIsProject = Boolean(fromGroupId && sectionByGroupId.get(fromGroupId)?.group?.task);
    const isDraggingThis = inPinned ? drag?.kind === 'pinned-conv' && drag.pinKey === pinKey : draggingFamily.has(c.id);

    return (
      <div
        className={`conv-item ${active ? 'active' : ''} ${isPinned ? 'pinned' : ''} ${isDraggingThis ? 'dragging' : ''} ${menuFor === rowMenuKey ? 'menu-open' : ''}`}
        draggable
        onDragStart={(e) => {
          e.stopPropagation();
          e.dataTransfer.setData(DRAG_TYPE, c.id);
          if (inPinned) e.dataTransfer.setData(DRAG_PINNED_TYPE, pinKey);
          e.dataTransfer.effectAllowed = 'move';
          if (inPinned) {
            startDrag({ kind: 'pinned-conv', convId: c.id, pinKey, fromSection: fromSecKey, fromIsProject });
          } else {
            startDrag({
              kind: 'conversation',
              convId: c.id,
              treeId: treeOf.get(c.id) ?? c.id,
              fromSection: fromSecKey,
              fromIsProject,
            });
          }
        }}
        onDragEnd={endDrag}
      >
        <a href={`#/c/${c.id}`} className="conv-link" draggable={false} title={c.taskPurpose ? `${c.title}\n${c.taskPurpose}` : undefined}>
          <span className="conv-title">
            {/* Indented no further: it says it is a branch of the one above it. */}
            {depth > MAX_INDENT && (
              <span className="conv-deep" aria-hidden>
                ↳
              </span>
            )}
            {s && <StatusDot status={s} />}
            {c.hasMeeting && (
              <span className="conv-meeting-icon" title={t.meeting.panelTitle} aria-hidden="true">
                <MeetingIcon size={13} />
              </span>
            )}
            {/* Its own element: the text of a flex row cannot end in an ellipsis. */}
            <span className="conv-title-text">{c.title}</span>
          </span>
          <span className="conv-meta">
            <MemberDots agents={c.agents} className="conv-dots" />
            {s && <span className={`conv-status ${s}`}>{statusLabel(s, c, t.sidebar)}</span>}
            {c.botSource && (
              <span className="conv-bot-tag" title={t.externalBots.sidebarBadge(c.botSource.name)}>
                {c.botSource.name}
              </span>
            )}
            {c.sorting && <span className="conv-sorting">{t.sidebar.sorting}</span>}
            {c.schedule && (c.schedule.enabled || scheduleTrouble(c.schedule)) && (
              <span
                className={`conv-schedule ${scheduleTrouble(c.schedule) ? 'warn' : ''}`}
                title={sidebarScheduleTitle(c.schedule, t, lang)}
                role="img"
                aria-label={sidebarScheduleTitle(c.schedule, t, lang)}
              >
                <ClockIcon size={12} />
              </span>
            )}
            {relativeTime(c.updatedAt, t)}
          </span>
        </a>
        {/* In the row's top-left corner, over it: shown on hover with a mouse, and once pinned (by touch, the
            ⋯ menu pins it). */}
        <button
          type="button"
          className="icon-button conv-pin"
          aria-label={pinLabel}
          title={pinLabel}
          disabled={c.id in pins}
          onClick={() => onPin(c.id, !isPinned)}
        >
          <PinIcon size={10} upright={isPinned} />
        </button>
        {node && foldButton(node)}
        <MenuButton
          className="icon-button conv-more"
          label={t.sidebar.moreFor(c.title)}
          items={items}
          onOpenChange={(open) => setMenuFor(open ? rowMenuKey : null)}
        >
          <MoreIcon size={16} />
        </MenuButton>
      </div>
    );
  };

  /** A deleted conversation the ones under it were branched from: only its title, which links nowhere. */
  const deletedRow = (node: ConvNode) => (
    <div className="conv-item conv-gone" title={t.message.branchGoneTitle}>
      <span className="conv-link">
        <span className="conv-title">
          <span className="conv-title-text">{node.title ? `${node.title}${t.message.branchGone}` : t.sidebar.deletedChat}</span>
        </span>
      </span>
      {foldButton(node)}
    </div>
  );

  /** Renders a conversation tree node; top-level nodes inside a section also accept intra-section reorder drops. */
  const renderNode = (
    node: ConvNode,
    depth = 0,
    ctx?: { section: GroupSection; treeIndex: number; inPinnedGroup?: boolean; deletedRootTreeId?: string; deletedRootLiveId?: string },
  ): ReactNode => {
    const sec = ctx?.section;
    const secKey = sec ? sectionKey(sec) : undefined;
    const canReorderHere = Boolean(sec && secKey && depth === 0 && !ctx?.inPinnedGroup);
    const dropIndicator =
      canReorderHere && reorderDrop?.scope === 'conversations' && reorderDrop.sectionKey === secKey && reorderDrop.targetTreeId === node.id
        ? reorderDrop.edge
        : undefined;

    const nodeReorderProps = canReorderHere
      ? {
          onDragOver: (e: DragEvent<HTMLDivElement>) => {
            const active = dragRef.current;
            if (!active || active.kind !== 'conversation' || active.fromSection !== secKey) return;
            if (active.treeId === node.id) {
              setReorderDrop((cur) => (cur?.scope === 'conversations' && cur.sectionKey === secKey ? null : cur));
              return;
            }
            const zone: SidebarDropZone = sec!.group ? (sec!.group.task ? 'projects' : 'groups') : 'chats';
            if (sidebarDropAction('conversation', zone, true, Boolean(sec!.group?.task)) !== 'reorder-conversations') return;
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = 'move';
            const edge = dropEdgeOf(e);
            setOver(null);
            setReorderDrop((cur) =>
              cur?.scope === 'conversations' && cur.sectionKey === secKey && cur.targetTreeId === node.id && cur.edge === edge
                ? cur
                : { scope: 'conversations', sectionKey: secKey!, targetTreeId: node.id, edge },
            );
          },
          onDragLeave: (e: DragEvent<HTMLDivElement>) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setReorderDrop((cur) =>
                cur?.scope === 'conversations' && cur.sectionKey === secKey && cur.targetTreeId === node.id ? null : cur,
              );
            }
          },
          onDrop: (e: DragEvent<HTMLDivElement>) => {
            const active = dragRef.current;
            if (!active || active.kind !== 'conversation' || active.fromSection !== secKey || active.treeId === node.id) return;
            const zone: SidebarDropZone = sec!.group ? (sec!.group.task ? 'projects' : 'groups') : 'chats';
            if (sidebarDropAction('conversation', zone, true, Boolean(sec!.group?.task)) !== 'reorder-conversations') return;
            e.preventDefault();
            e.stopPropagation();
            const edge = dropEdgeOf(e);
            const draggedTreeId = active.treeId;
            endDrag();
            const next = reorderByDrop(
              sec!.trees.map((tr) => tr.id),
              draggedTreeId,
              node.id,
              edge,
            );
            if (next) void reorderSectionConversations(sec!, next);
          },
        }
      : {};

    const deletedRootTreeId = depth === 0 && !node.conv && sec && !ctx?.inPinnedGroup ? node.id : ctx?.deletedRootTreeId;
    const deletedRootLiveId = depth === 0 && !node.conv && sec && !ctx?.inPinnedGroup ? liveIdOfTree(node) : ctx?.deletedRootLiveId;
    const allowRowReorder =
      Boolean(sec && !ctx?.inPinnedGroup) &&
      (depth === 0 || (Boolean(node.conv) && deletedRootLiveId !== undefined && node.conv!.id === deletedRootLiveId));

    return (
      <div key={node.id} className={`conv-node ${dropIndicator ? `drop-${dropIndicator}` : ''}`} {...nodeReorderProps}>
        {node.conv
          ? conversationRow(node.conv, node, depth, {
              ...(allowRowReorder && sec && ctx ? { section: sec, treeIndex: ctx.treeIndex, treeId: deletedRootTreeId ?? node.id } : {}),
              ...(ctx?.inPinnedGroup ? { menuKeyPrefix: 'pinned-child:' } : {}),
            })
          : deletedRow(node)}
        {node.children.length > 0 && !folded.has(node.id) && (
          <div className={`conv-children ${depth >= MAX_INDENT ? 'flat' : ''}`}>
            {node.children.map((child) => renderNode(child, depth + 1, ctx ? { ...ctx, deletedRootTreeId, deletedRootLiveId } : undefined))}
          </div>
        )}
      </div>
    );
  };

  /** What lights up a section while a conversation is dragged across groups: where it can go, and where it is over. */
  const dropClass = (key: string) =>
    drag && (drag.kind === 'conversation' || drag.kind === 'pinned-conv') ? `drop-target ${over === key ? 'drop-over' : ''}` : '';

  /** Menu items for a group or project row (used in both Projects/Groups and Pinned). */
  const groupMenuItems = (group: ConversationGroup, isPinned: boolean, reorderMenu: MenuItem[], inPinned: boolean): MenuItem[] => {
    const project = Boolean(group.task);
    return [
      {
        key: 'pin',
        label: isPinned ? t.sidebar.unpinShort : t.sidebar.pinShort,
        icon: <PinIcon size={14} upright={isPinned} />,
        disabled: group.id in groupPins,
        onSelect: () => onPinGroup(group.id, !isPinned),
      },
      {
        key: 'office',
        label: project ? t.office.openProjectOffice : t.office.openGroupOffice,
        icon: <OfficeIcon size={15} />,
        onSelect: () =>
          navigate({
            page: 'office',
            scope: project ? { kind: 'project', groupId: group.id } : { kind: 'group', groupId: group.id },
          }),
      },
      // A new chat that joins the project before its first turn (New chat, with the project on it).
      ...(project
        ? [
            {
              key: 'new',
              label: t.taskGroup.newTask,
              icon: <PlusIcon size={14} />,
              onSelect: () => navigate({ page: 'new', group: group.id }),
            },
            {
              key: 'share',
              label: t.share.project.menuItem,
              icon: <ShareIcon size={14} />,
              onSelect: () => navigate({ page: 'task', id: group.id, share: true }),
            },
          ]
        : []),
      {
        key: 'rename',
        label: project ? t.sidebar.renameProject : t.sidebar.renameGroup,
        icon: <PencilIcon size={14} />,
        onSelect: () => setRenaming({ id: group.id, inPinned }),
      },
      ...reorderMenu,
      project
        ? { key: 'plain', label: t.taskGroup.turnBack, icon: <FolderIcon size={15} />, onSelect: () => void turnPlain(group) }
        : { key: 'make', label: t.taskGroup.make, icon: <BoardIcon size={15} />, onSelect: () => setMaking(group) },
      {
        key: 'delete',
        label: project ? t.sidebar.deleteProject : t.sidebar.deleteGroup,
        icon: <TrashIcon size={15} />,
        danger: true,
        divider: true,
        onSelect: () => setRemoving(group),
      },
    ];
  };

  /** A group or a project in Projects / Groups: its row (a project's name opens its board), then its conversations. */
  const groupBlock = (section: GroupSection, index: number, listIds: readonly string[]) => {
    const group = section.group!;
    const key = sectionKey(section);
    const isCollapsed = collapsed.has(key);
    const count = section.conversations.length;
    const status = isCollapsed ? groupStatus(section.conversations, seen) : undefined;
    const project = Boolean(group.task);
    const progress = group.task?.progress;
    const isPinned = groupPinnedAt(group, groupPins) !== undefined;
    const pinLabel = isPinned ? t.sidebar.unpin(group.name) : t.sidebar.pin(group.name);
    const toggleLabel = isCollapsed ? t.sidebar.expandGroup(group.name) : t.sidebar.collapseGroup(group.name);
    const reorderMenu = stepItems(index, listIds.length, (dir) => {
      const next = stepReorder(listIds, group.id, dir);
      if (!next) return;
      if (project) void reorderProjects(next);
      else void reorderPlainGroups(next);
    });
    const items = groupMenuItems(group, isPinned, reorderMenu, false);
    const isDraggingThis =
      (project && drag?.kind === 'project' && drag.groupId === group.id) ||
      (!project && drag?.kind === 'group' && drag.groupId === group.id);
    const dropIndicator =
      (project && reorderDrop?.scope === 'projects' && reorderDrop.targetId === group.id) ||
      (!project && reorderDrop?.scope === 'groups' && reorderDrop.targetId === group.id)
        ? reorderDrop.edge
        : undefined;
    /** On the row's end: how far its board is, how many conversations it has, or none yet; while dragged over, what dropping does. */
    const aside =
      draggingConvId && over === key ? (
        <span className="group-drop-hint">{project ? t.sidebar.dropToConfirm : t.sidebar.dropToMove}</span>
      ) : !count ? (
        <span className="group-none">{project ? t.taskGroup.noTasksYet : t.sidebar.noChatsYet}</span>
      ) : project ? (
        progress ? (
          <span className="group-count" title={t.taskGroup.progressTasks(progress.done, progress.total)}>
            {`${progress.done}/${progress.total}`}
          </span>
        ) : null
      ) : (
        <span className="group-count">{count}</span>
      );
    return (
      <section
        key={key}
        className={`conv-group ${project ? 'is-project' : ''} ${isDraggingThis ? 'dragging' : ''} ${dropClass(key)} ${dropIndicator ? `drop-${dropIndicator}` : ''} ${menuFor === key ? 'menu-open' : ''}`}
        aria-label={group.name}
        {...sectionDropProps(section)}
      >
        {renaming?.id === group.id && !renaming.inPinned ? (
          <GroupNameField initial={group.name} onSave={(n) => rename(group, n)} onCancel={() => setRenaming(null)} />
        ) : (
          <div
            className={`group-head ${isPinned ? 'pinned' : ''}`}
            draggable
            onDragStart={(e) => {
              e.stopPropagation();
              e.dataTransfer.setData(project ? DRAG_PROJECT_TYPE : DRAG_GROUP_TYPE, group.id);
              e.dataTransfer.effectAllowed = 'move';
              startDrag(project ? { kind: 'project', groupId: group.id } : { kind: 'group', groupId: group.id });
            }}
            onDragEnd={endDrag}
          >
            <button
              type="button"
              className="group-chevron-button"
              draggable={false}
              aria-expanded={!isCollapsed}
              aria-label={toggleLabel}
              title={toggleLabel}
              onClick={() => toggle(key)}
            >
              <span className={`group-chevron ${isCollapsed ? '' : 'open'}`}>
                <ChevronIcon size={14} />
              </span>
            </button>
            {project ? (
              <a
                className="group-link"
                href={`#/task/${encodeURIComponent(group.id)}`}
                draggable={false}
                aria-label={t.taskGroup.openProject(group.name)}
              >
                <span className="group-task" aria-hidden>
                  <BoardIcon size={14} />
                </span>
                <span className="group-name">{group.name}</span>
                {group.botSource && (
                  <span className="conv-bot-tag" title={t.externalBots.sidebarBadge(group.botSource.name)}>
                    {group.botSource.name}
                  </span>
                )}
                {status && <StatusDot status={status} title={t.sidebar.status[status]} />}
                {aside}
                <span className="group-open" aria-hidden>
                  <ChevronIcon size={13} />
                </span>
              </a>
            ) : (
              <button type="button" className="group-toggle" draggable={false} aria-expanded={!isCollapsed} onClick={() => toggle(key)}>
                <span className="group-name">{group.name}</span>
                {status && <StatusDot status={status} title={t.sidebar.status[status]} />}
                {aside}
              </button>
            )}
            <button
              type="button"
              className="icon-button conv-pin"
              aria-label={pinLabel}
              title={pinLabel}
              disabled={group.id in groupPins}
              onClick={() => onPinGroup(group.id, !isPinned)}
            >
              <PinIcon size={10} upright={isPinned} />
            </button>
            <MenuButton
              className="icon-button group-more"
              label={t.sidebar.moreFor(group.name)}
              items={items}
              onOpenChange={(open) => setMenuFor(open ? key : null)}
            >
              <MoreIcon size={16} />
            </MenuButton>
          </div>
        )}
        {!isCollapsed && section.trees.map((tree, ti) => renderNode(tree, 0, { section, treeIndex: ti }))}
      </section>
    );
  };

  /** Drag-and-drop handlers for reordering items inside the Pinned section. */
  const pinnedDropProps = (pinKey: string) => ({
    onDragOver: (e: DragEvent<HTMLDivElement>) => {
      const kind = dragKindOf(e);
      if (!kind) return;
      if (sidebarDropAction(kind, 'pinned', false, false) !== 'reorder-pinned') return;
      const active = dragRef.current;
      if ((active?.kind === 'pinned-conv' || active?.kind === 'pinned-group') && active.pinKey === pinKey) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      const edge = dropEdgeOf(e);
      setOver(null);
      setReorderDrop((cur) =>
        cur?.scope === 'pinned' && cur.targetKey === pinKey && cur.edge === edge ? cur : { scope: 'pinned', targetKey: pinKey, edge },
      );
    },
    onDragLeave: (e: DragEvent<HTMLDivElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
        setReorderDrop((cur) => (cur?.scope === 'pinned' && cur.targetKey === pinKey ? null : cur));
      }
    },
    onDrop: (e: DragEvent<HTMLDivElement>) => {
      const kind = dragKindOf(e);
      if (!kind) return;
      if (sidebarDropAction(kind, 'pinned', false, false) !== 'reorder-pinned') return;
      e.preventDefault();
      e.stopPropagation();
      const active = dragRef.current;
      const draggedKey =
        active?.kind === 'pinned-conv' || active?.kind === 'pinned-group' ? active.pinKey : e.dataTransfer.getData(DRAG_PINNED_TYPE);
      const edge = dropEdgeOf(e);
      endDrag();
      const nextKeys = reorderByDrop(pinnedKeys, draggedKey, pinKey, edge);
      if (!nextKeys) return;
      const nextRefs = nextKeys.map(parsePinnedRefKey).filter((r): r is PinnedItemRef => Boolean(r));
      void reorderPinnedList(nextRefs);
    },
  });

  /** Renders one entry inside the Pinned section: a conversation, a pinned project, or a pinned plain group. */
  const renderPinnedEntry = (entry: PinnedEntry, index: number) => {
    const pinKey = pinnedRefKey({ kind: entry.kind, id: entry.id });
    const dropIndicator = reorderDrop?.scope === 'pinned' && reorderDrop.targetKey === pinKey ? reorderDrop.edge : undefined;
    if (entry.kind === 'conversation') {
      return (
        <div
          key={pinKey}
          className={`conv-node pinned-item-node ${dropIndicator ? `drop-${dropIndicator}` : ''}`}
          {...pinnedDropProps(pinKey)}
        >
          {conversationRow(entry.conv, undefined, 0, { inPinned: true, pinnedIndex: index, menuKeyPrefix: 'pinned:' })}
        </div>
      );
    }
    const group = entry.group;
    const section = sectionByGroupId.get(group.id) ?? { group, conversations: [], trees: [] };
    const project = Boolean(group.task);
    const isExpanded = expandedPinned.has(group.id);
    const count = section.conversations.length;
    const status = !isExpanded ? groupStatus(section.conversations, seen) : undefined;
    const progress = group.task?.progress;
    const toggleLabel = isExpanded ? t.sidebar.collapseGroup(group.name) : t.sidebar.expandGroup(group.name);
    const pinLabel = t.sidebar.unpin(group.name);
    const rowMenuKey = `pinned-group:${group.id}`;
    const reorderMenu = stepItems(index, pinned.length, (dir) => {
      const nextKeys = stepReorder(pinnedKeys, pinKey, dir);
      if (!nextKeys) return;
      const nextRefs = nextKeys.map(parsePinnedRefKey).filter((r): r is PinnedItemRef => Boolean(r));
      void reorderPinnedList(nextRefs);
    });
    const items = groupMenuItems(group, true, reorderMenu, true);
    const isDraggingThis = drag?.kind === 'pinned-group' && drag.pinKey === pinKey;
    const aside = !count ? (
      <span className="group-none">{project ? t.taskGroup.noTasksYet : t.sidebar.noChatsYet}</span>
    ) : project ? (
      progress ? (
        <span className="group-count" title={t.taskGroup.progressTasks(progress.done, progress.total)}>
          {`${progress.done}/${progress.total}`}
        </span>
      ) : null
    ) : (
      <span className="group-count">{count}</span>
    );
    return (
      <div
        key={pinKey}
        className={`conv-node pinned-item-node pinned-group-node ${project ? 'is-project' : ''} ${isDraggingThis ? 'dragging' : ''} ${dropIndicator ? `drop-${dropIndicator}` : ''} ${menuFor === rowMenuKey ? 'menu-open' : ''}`}
        {...pinnedDropProps(pinKey)}
      >
        {renaming?.id === group.id && renaming.inPinned ? (
          <GroupNameField initial={group.name} onSave={(n) => rename(group, n)} onCancel={() => setRenaming(null)} />
        ) : (
          <div
            className="group-head pinned"
            draggable
            onDragStart={(e) => {
              e.stopPropagation();
              e.dataTransfer.setData(DRAG_PINNED_TYPE, pinKey);
              e.dataTransfer.effectAllowed = 'move';
              startDrag({ kind: 'pinned-group', groupId: group.id, pinKey });
            }}
            onDragEnd={endDrag}
          >
            <button
              type="button"
              className="group-chevron-button"
              draggable={false}
              aria-expanded={isExpanded}
              aria-label={toggleLabel}
              title={toggleLabel}
              onClick={() => togglePinnedGroup(group.id)}
            >
              <span className={`group-chevron ${isExpanded ? 'open' : ''}`}>
                <ChevronIcon size={14} />
              </span>
            </button>
            {project ? (
              <a
                className="group-link"
                href={`#/task/${encodeURIComponent(group.id)}`}
                draggable={false}
                aria-label={t.taskGroup.openProject(group.name)}
              >
                <span className="group-task" aria-hidden>
                  <BoardIcon size={14} />
                </span>
                <span className="group-name">{group.name}</span>
                {status && <StatusDot status={status} title={t.sidebar.status[status]} />}
                {aside}
                <span className="group-open" aria-hidden>
                  <ChevronIcon size={13} />
                </span>
              </a>
            ) : (
              <button
                type="button"
                className="group-toggle"
                draggable={false}
                aria-expanded={isExpanded}
                onClick={() => togglePinnedGroup(group.id)}
              >
                <span className="pinned-group-folder" aria-hidden>
                  <FolderIcon size={14} />
                </span>
                <span className="group-name">{group.name}</span>
                {status && <StatusDot status={status} title={t.sidebar.status[status]} />}
                {aside}
              </button>
            )}
            <button
              type="button"
              className="icon-button conv-pin"
              aria-label={pinLabel}
              title={pinLabel}
              disabled={group.id in groupPins}
              onClick={() => onPinGroup(group.id, false)}
            >
              <PinIcon size={10} upright />
            </button>
            <MenuButton
              className="icon-button group-more"
              label={t.sidebar.moreFor(group.name)}
              items={items}
              onOpenChange={(open) => setMenuFor(open ? rowMenuKey : null)}
            >
              <MoreIcon size={16} />
            </MenuButton>
          </div>
        )}
        {isExpanded && section.trees.length > 0 && (
          <div className="pinned-group-children">
            {section.trees.map((tree, ti) => renderNode(tree, 0, { section, treeIndex: ti, inPinnedGroup: true }))}
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      {warning && (
        <TaskMoveDialog
          move={warning}
          onCancel={() => setWarning(null)}
          onConfirm={async () => {
            setWarning(null);
            await move(warning.convId, warning.to, true);
          }}
        />
      )}
      {making && (
        <TaskGroupDialog
          appStatus={appStatus}
          group={making}
          existingChats={conversations.filter((c) => c.groupId === making.id).length}
          onClose={() => setMaking(null)}
          onDone={onChanged}
        />
      )}
      {removing && (
        <DeleteGroupDialog
          group={removing}
          chats={conversations.filter((c) => c.groupId === removing.id)}
          onClose={() => setRemoving(null)}
          onDone={(deleted) => {
            setRemoving(null);
            onChanged();
            onDeletedChats(deleted);
          }}
        />
      )}
      {/* Pinned, the first of the four sections and with a head like theirs, always there and always open (design
          8.4). Pinned items (chats, projects, and groups) can be dragged to reorder among themselves; unpinned
          items are pinned with their pin button or ⋯ menu. */}
      <section className={`conv-group conv-pinned ${pinned.length ? '' : 'is-empty'}`} aria-label={t.sidebar.pinned}>
        <div className="sidebar-section-head">
          <span className="sidebar-section-title">{t.sidebar.pinned}</span>
        </div>
        {pinned.length ? (
          pinned.map((entry, idx) => renderPinnedEntry(entry, idx))
        ) : (
          <p className="sidebar-section-empty">{t.sidebar.noPinned}</p>
        )}
      </section>
      <span ref={listTop} hidden />
      {/* Pinned's three below are always there too, each with a line saying what it holds when it holds nothing yet
          (design 9.3, 10.8): Projects, Groups (the lead member's suggestions once there are chats), Chats. */}
      <div className="sidebar-section" role="group" aria-label={t.sidebar.projects}>
        <div className="sidebar-section-head">
          <span className="sidebar-section-title">{t.sidebar.projects}</span>
          {projects.length > 0 && (
            <a
              className="xp-sidebar-map-btn"
              href="#/projects/map"
              aria-current={route.page === 'projectsMap' ? 'page' : undefined}
              title={t.taskGroup.crossProject.openMap}
            >
              {t.taskGroup.crossProject.openMap}
            </a>
          )}
        </div>
        {projects.length ? (
          projects.map((sec, idx) => groupBlock(sec, idx, projectIds))
        ) : (
          <p className="sidebar-section-empty">{t.sidebar.noProjects}</p>
        )}
      </div>
      <div className="sidebar-section" role="group" aria-label={t.sidebar.groups}>
        <div className="sidebar-section-head">
          <span className="sidebar-section-title">{t.sidebar.groups}</span>
          {onOrganize && (
            <MenuButton
              className="icon-button sidebar-section-action"
              label={t.sidebar.moreFor(t.sidebar.groups)}
              items={[
                {
                  key: 'organize',
                  label: t.groupsDraft.open,
                  hint: t.sidebar.organizeHint,
                  icon: <Logo size={16} />,
                  onSelect: onOrganize,
                },
              ]}
            >
              <MoreIcon size={16} />
            </MenuButton>
          )}
        </div>
        {plain.length ? (
          plain.map((sec, idx) => groupBlock(sec, idx, plainIds))
        ) : (
          <p className="sidebar-section-empty">{t.sidebar.noGroups}</p>
        )}
      </div>
      {/* Chats: the conversations in no group, its rows right under its name; while one is dragged out of a
          group, it lights up as where it can go; dragging between chats inside it reorders them. */}
      <section
        className={`conv-group conv-other ${dropClass(sectionKey(other))}`}
        aria-label={t.sidebar.otherGroup}
        {...sectionDropProps(other)}
      >
        <div className="sidebar-section-head">
          <span className="sidebar-section-title">{t.sidebar.otherGroup}</span>
          {draggingConvId && over === sectionKey(other) && <span className="group-drop-hint">{t.sidebar.dropToMove}</span>}
        </div>
        {other.trees.length ? (
          other.trees.map((tree, ti) => renderNode(tree, 0, { section: other, treeIndex: ti }))
        ) : (
          <p className="sidebar-section-empty">{conversations.length ? t.sidebar.allGrouped : t.sidebar.noChats}</p>
        )}
      </section>
    </>
  );
}

/**
 * A conversation's state in the sidebar, or the most urgent of a folded group's or branch's: a dot in
 * its colour, or while agents reply, the app's loader (the Logo turning) in the dot's place. With a
 * `title` it says the state on hover; without one, the row says it.
 */
export function StatusDot({ status, title }: { status: ConvStatus; title?: string }) {
  return (
    <span className={`status-dot ${status}`} title={title} aria-hidden={title === undefined ? true : undefined}>
      {status === 'running' && <LogoSpinner size={12} />}
    </span>
  );
}
