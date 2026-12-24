import type { DraftAppStatus } from '../draftAppStatus';
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import type { ConversationGroup, ConversationSummary } from '../../shared/types';
import { GROUP_LIMITS } from '../../shared/types';
import { api } from '../api';
import { navigate, type Route } from '../App';
import { useI18n, useT } from '../i18n';
import { scheduleTrouble, sidebarScheduleTitle } from '../schedule';
import {
  DRAG_TYPE,
  MAX_INDENT,
  descendants,
  familyIds,
  familySizes,
  foldedNow,
  groupSections,
  groupStatus,
  moveFamily,
  pinnedAt,
  pinnedConversations,
  readCollapsedBranches,
  readCollapsedGroups,
  revealIn,
  sectionKey,
  settleMoves,
  undoMoves,
  writeCollapsedBranches,
  writeCollapsedGroups,
  type ConvNode,
  type GroupSection,
  type PendingPins,
} from '../sidebar';
import type { ConvStatus } from '../locales/zh-TW';
import { convStatus, relativeTime, statusLabel } from '../util';
import {
  BoardIcon,
  LockIcon,
  BranchIcon,
  ChevronIcon,
  ClockIcon,
  FolderIcon,
  FolderPlusIcon,
  MeetingIcon,
  MoreIcon,
  PencilIcon,
  PinIcon,
  PlusIcon,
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
  groups: ConversationGroup[];
  seen: Record<string, number>;
  /** Groups or conversations changed: load them again. */
  onChanged: () => void;
  onDelete: (c: ConversationSummary) => void;
  /** Chats deleted with their group or project: one that is open closes. */
  onDeletedChats: (ids: string[]) => void;
  /** The lead agent's suggestions for the groups (once there are conversations to organize). */
  onOrganize?: () => void;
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
 * The conversations in their sections (design 8.4, 10.6, 10.8), each always there: the pinned ones first (each
 * also in its place), then the projects (task groups), each name opening its board, then the user's groups, then
 * "Other". A group or project with no conversations takes one line. In a group, each conversation branched
 * from another is under it, and a family of them is moved as one. Each row's actions are in its ⋯ menu
 * (shown on hover with a mouse, always by touch); while a conversation is dragged, where it can go lights up.
 */
export function SidebarGroups({
  appStatus,
  route,
  conversations,
  pins,
  onPin,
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
  /** Moves not yet reported back by the server, so the conversation does not jump back meanwhile. */
  const [moves, setMoves] = useState<Record<string, string | null>>({});
  const [dragging, setDragging] = useState<string | null>(null);
  /** The section a conversation is dragged over. */
  const [over, setOver] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  /** A move into or out of a task group, waiting for the user to confirm its warning. */
  const [warning, setWarning] = useState<TaskMove | null>(null);
  /** The group being made a task group (its dialog open). */
  const [making, setMaking] = useState<ConversationGroup | null>(null);
  /** The group or project being deleted: its dialog asks whether its chats go too. */
  const [removing, setRemoving] = useState<ConversationGroup | null>(null);
  /** The row whose ⋯ menu is open: its buttons stay shown meanwhile. */
  const [menuFor, setMenuFor] = useState<string | null>(null);

  useEffect(() => setMoves((m) => settleMoves(m, conversations)), [conversations]);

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

  const fold = (id: string) => {
    // Nodes gone from the sidebar are forgotten meanwhile.
    const next = foldedNow(folded, conversations);
    if (folded.has(id)) next.delete(id);
    else next.add(id);
    setFolded(next);
    writeCollapsedBranches(next);
  };

  const sections = groupSections(conversations, groups, moves);
  /** The group each conversation shows in (its family's). */
  const shownIn = new Map(sections.flatMap((s) => s.conversations.map((c) => [c.id, s.group?.id ?? null] as const)));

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
    onChanged();
  };

  const rename = async (group: ConversationGroup, name: string) => {
    try {
      await api.renameGroup(group.id, name);
    } catch (e) {
      return (e as Error).message;
    }
    setRenaming(null);
    onChanged();
  };

  /** A project made a plain group again, as on its board: asked first, its cards and messages deleted. */
  const turnPlain = async (group: ConversationGroup) => {
    if (!confirm(t.taskGroup.confirmTurnBack(group.name))) return;
    try {
      await api.setTaskGroup(group.id, false);
    } catch (e) {
      alert(t.taskGroup.failed((e as Error).message));
    }
    onChanged();
  };

  const dropProps = (section: GroupSection) => {
    const key = sectionKey(section);
    const carries = (e: DragEvent) => e.dataTransfer.types.includes(DRAG_TYPE);
    return {
      onDragOver: (e: DragEvent) => {
        if (!carries(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (over !== key) setOver(key);
      },
      onDragLeave: (e: DragEvent<HTMLElement>) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((k) => (k === key ? null : k));
      },
      onDrop: (e: DragEvent) => {
        if (!carries(e)) return;
        e.preventDefault();
        setOver(null);
        setDragging(null);
        void move(e.dataTransfer.getData(DRAG_TYPE), section.group?.id ?? null);
      },
    };
  };

  const pinned = pinnedConversations(conversations, pins);
  /** The family being dragged: it moves as one. */
  const draggingFamily = new Set(dragging ? familyIds(conversations, dragging) : []);
  const sizes = familySizes(conversations);
  // Projects newest first, so a new one is at the top (and in view: below).
  const projects = sections.filter((s) => s.group?.task).sort((a, b) => b.group!.task!.since - a.group!.task!.since);
  const plain = sections.filter((s) => s.group && !s.group.task);
  const other = sections.find((s) => !s.group)!;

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

  /** Where a conversation can be moved to, from its ⋯ menu: the projects, the groups, then Other. */
  const destinations = (c: ConversationSummary): MenuItem[] => {
    const current = shownIn.get(c.id) ?? null;
    const to = (id: string | null) => () => void move(c.id, id);
    return [
      // No chat moves into a private project: it is made there (docs/architecture.md, "Private projects").
      ...projects
        .filter(({ group: g }) => !g!.task?.privacy)
        .map(({ group: g }) => ({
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

  /**
   * A conversation's row: in its group, under the one it was branched from (`node`, `depth`), or on its
   * own among the pinned ones (no `node`).
   */
  const conversationRow = (c: ConversationSummary, node: ConvNode | undefined, depth: number) => {
    const active = route.page === 'chat' && route.id === c.id;
    const s = convStatus(c, seen[c.id]);
    const isPinned = pinnedAt(c, pins) !== undefined;
    const pinLabel = isPinned ? t.sidebar.unpin(c.title) : t.sidebar.pin(c.title);
    const family = sizes.get(c.id) ?? 1;
    // A private project's chat never leaves it.
    const inPrivate = Boolean(groups.find((g) => g.id === shownIn.get(c.id))?.task?.privacy);
    const items: MenuItem[] = [
      {
        key: 'pin',
        label: isPinned ? t.sidebar.unpinShort : t.sidebar.pinShort,
        icon: <PinIcon size={14} upright={isPinned} />,
        disabled: c.id in pins,
        onSelect: () => onPin(c.id, !isPinned),
      },
      { key: 'branch', label: t.branchDialog.open, icon: <BranchIcon size={15} />, onSelect: () => onBranch(c.id, c.title) },
      ...(groups.length > 0 && !inPrivate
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
      {
        key: 'delete',
        label: t.sidebar.deleteConversation,
        icon: <TrashIcon size={15} />,
        danger: true,
        divider: true,
        onSelect: () => onDelete(c),
      },
    ];
    return (
      <div
        className={`conv-item ${active ? 'active' : ''} ${isPinned ? 'pinned' : ''} ${draggingFamily.has(c.id) ? 'dragging' : ''} ${menuFor === c.id ? 'menu-open' : ''}`}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData(DRAG_TYPE, c.id);
          e.dataTransfer.effectAllowed = 'move';
          setDragging(c.id);
        }}
        onDragEnd={() => {
          setDragging(null);
          setOver(null);
        }}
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
          onOpenChange={(open) => setMenuFor(open ? c.id : null)}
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

  const renderNode = (node: ConvNode, depth = 0): ReactNode => (
    <div key={node.id} className="conv-node">
      {node.conv ? conversationRow(node.conv, node, depth) : deletedRow(node)}
      {node.children.length > 0 && !folded.has(node.id) && (
        <div className={`conv-children ${depth >= MAX_INDENT ? 'flat' : ''}`}>
          {node.children.map((child) => renderNode(child, depth + 1))}
        </div>
      )}
    </div>
  );

  /** What lights up a section while a conversation is dragged: where it can go, and where it is over. */
  const dropClass = (key: string) => (dragging ? `drop-target ${over === key ? 'drop-over' : ''}` : '');

  /** A group or a project: its row (a project's name opens its board), then its conversations. */
  const groupBlock = (section: GroupSection) => {
    const group = section.group!;
    const key = sectionKey(section);
    const isCollapsed = collapsed.has(key);
    const count = section.conversations.length;
    const status = isCollapsed ? groupStatus(section.conversations, seen) : undefined;
    const project = Boolean(group.task);
    const progress = group.task?.progress;
    const toggleLabel = isCollapsed ? t.sidebar.expandGroup(group.name) : t.sidebar.collapseGroup(group.name);
    const items: MenuItem[] = [
      // A new chat that joins the project before its first turn (New chat, with the project on it).
      ...(project
        ? [
            {
              key: 'new',
              label: t.taskGroup.newTask,
              icon: <PlusIcon size={14} />,
              onSelect: () => navigate({ page: 'new', group: group.id }),
            },
          ]
        : []),
      {
        key: 'rename',
        label: project ? t.sidebar.renameProject : t.sidebar.renameGroup,
        icon: <PencilIcon size={14} />,
        onSelect: () => setRenaming(group.id),
      },
      // A private project stays one while it lives.
      ...(group.task?.privacy
        ? []
        : [
            project
              ? { key: 'plain', label: t.taskGroup.turnBack, icon: <FolderIcon size={15} />, onSelect: () => void turnPlain(group) }
              : { key: 'make', label: t.taskGroup.make, icon: <BoardIcon size={15} />, onSelect: () => setMaking(group) },
          ]),
      {
        key: 'delete',
        label: project ? t.sidebar.deleteProject : t.sidebar.deleteGroup,
        icon: <TrashIcon size={15} />,
        danger: true,
        divider: true,
        onSelect: () => setRemoving(group),
      },
    ];
    /** On the row's end: how far its board is, how many conversations it has, or none yet; while dragged over, what dropping does. */
    const aside =
      dragging && over === key ? (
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
        className={`conv-group ${project ? 'is-project' : ''} ${dropClass(key)} ${menuFor === key ? 'menu-open' : ''}`}
        aria-label={group.name}
        {...dropProps(section)}
      >
        {renaming === group.id ? (
          <GroupNameField initial={group.name} onSave={(n) => rename(group, n)} onCancel={() => setRenaming(null)} />
        ) : (
          <div className="group-head">
            <button
              type="button"
              className="group-chevron-button"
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
              <a className="group-link" href={`#/task/${encodeURIComponent(group.id)}`} aria-label={t.taskGroup.openProject(group.name)}>
                <span className="group-task" aria-hidden>
                  <BoardIcon size={14} />
                </span>
                <span className="group-name">{group.name}</span>
                {group.task?.privacy && (
                  <span className="private-mark" title={t.taskGroup.privacy.badgeTitle}>
                    <LockIcon size={13} />
                    <span className="visually-hidden">{t.taskGroup.privacy.badge}</span>
                  </span>
                )}
                {status && <StatusDot status={status} title={t.sidebar.status[status]} />}
                {aside}
                <span className="group-open" aria-hidden>
                  <ChevronIcon size={13} />
                </span>
              </a>
            ) : (
              <button type="button" className="group-toggle" aria-expanded={!isCollapsed} onClick={() => toggle(key)}>
                <span className="group-name">{group.name}</span>
                {status && <StatusDot status={status} title={t.sidebar.status[status]} />}
                {aside}
              </button>
            )}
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
        {!isCollapsed && section.trees.map((tree) => renderNode(tree))}
      </section>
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
          8.4). Not a drop target: a conversation is pinned with its pin. */}
      <section className={`conv-group conv-pinned ${pinned.length ? '' : 'is-empty'}`} aria-label={t.sidebar.pinned}>
        <div className="sidebar-section-head">
          <span className="sidebar-section-title">{t.sidebar.pinned}</span>
        </div>
        {pinned.length ? (
          pinned.map((c) => (
            <div key={c.id} className="conv-node">
              {conversationRow(c, undefined, 0)}
            </div>
          ))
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
        </div>
        {projects.length ? projects.map(groupBlock) : <p className="sidebar-section-empty">{t.sidebar.noProjects}</p>}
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
        {plain.length ? plain.map(groupBlock) : <p className="sidebar-section-empty">{t.sidebar.noGroups}</p>}
      </div>
      {/* Chats: the conversations in no group, its rows right under its name; while one is dragged out of a
          group, it lights up as where it can go. */}
      <section className={`conv-group conv-other ${dropClass(sectionKey(other))}`} aria-label={t.sidebar.otherGroup} {...dropProps(other)}>
        <div className="sidebar-section-head">
          <span className="sidebar-section-title">{t.sidebar.otherGroup}</span>
          {dragging && over === sectionKey(other) && <span className="group-drop-hint">{t.sidebar.dropToMove}</span>}
        </div>
        {other.trees.length ? (
          other.trees.map((tree) => renderNode(tree))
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
