import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import type { ConversationGroup, ConversationSummary } from '../../shared/types';
import { GROUP_LIMITS } from '../../shared/types';
import { api } from '../api';
import type { Route } from '../App';
import { useI18n, useT } from '../i18n';
import { scheduleTrouble, sidebarScheduleTitle } from '../schedule';
import {
  DRAG_TYPE,
  MAX_INDENT,
  PINNED_KEY,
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
import { convStatus, relativeTime } from '../util';
import { BoardIcon, BranchIcon, ChevronIcon, ClockIcon, FolderIcon, FolderPlusIcon, PencilIcon, PinIcon, TrashIcon } from './icons';
import { TaskGroupDialog, TaskMoveDialog } from './TaskDialogs';
import { taskMove, type TaskMove } from '../taskGroups';
import { LogoSpinner } from './Logo';
import { MemberDots } from './MemberDots';

interface Props {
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
}

/**
 * The new group's name field, which takes the place of the New group / Search buttons the way the
 * search field does: Enter creates the group, Escape or × closes it.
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
 * The conversations in their groups: the pinned ones first (each also in its group), then the user's
 * groups, then "Other". In a group, each conversation branched from another is under it, and a family
 * of them is dragged between groups as one.
 */
export function SidebarGroups({ route, conversations, pins, onPin, groups, seen, onChanged, onDelete, onBranch }: Props) {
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

  useEffect(() => setMoves((m) => settleMoves(m, conversations)), [conversations]);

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

  const remove = async (group: ConversationGroup) => {
    if (!confirm(group.task ? t.sidebar.confirmDeleteTaskGroup(group.name) : t.sidebar.confirmDeleteGroup(group.name))) return;
    try {
      await api.deleteGroup(group.id);
    } catch (e) {
      alert(t.sidebar.deleteGroupFailed((e as Error).message));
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

  const empty = !conversations.length && !groups.length;
  const pinned = pinnedConversations(conversations, pins);
  /** The family being dragged: it moves as one. */
  const draggingFamily = new Set(dragging ? familyIds(conversations, dragging) : []);
  const sizes = familySizes(conversations);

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

  /**
   * A conversation's row: in its group, under the one it was branched from (`node`, `depth`), or on its
   * own among the pinned ones (no `node`).
   */
  const conversationRow = (c: ConversationSummary, node: ConvNode | undefined, depth: number) => {
    const active = route.page === 'chat' && route.id === c.id;
    const s = convStatus(c, seen[c.id]);
    const current = shownIn.get(c.id) ?? null;
    const moveLabel = (sizes.get(c.id) ?? 1) > 1 ? t.sidebar.moveFamilyTo(c.title) : t.sidebar.moveTo(c.title);
    const isPinned = pinnedAt(c, pins) !== undefined;
    const pinLabel = isPinned ? t.sidebar.unpin(c.title) : t.sidebar.pin(c.title);
    return (
      <div
        className={`conv-item ${active ? 'active' : ''} ${isPinned ? 'pinned' : ''} ${draggingFamily.has(c.id) ? 'dragging' : ''}`}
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
            {/* Its own element: the text of a flex row cannot end in an ellipsis. */}
            <span className="conv-title-text">{c.title}</span>
          </span>
          <span className="conv-meta">
            <MemberDots agents={c.agents} className="conv-dots" />
            {s && <span className={`conv-status ${s}`}>{t.sidebar.status[s]}</span>}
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
        {/* In the row's top-left corner, over it: shown on hover (always on a touch screen, and once pinned). */}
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
        <button
          type="button"
          className="icon-button conv-branch"
          aria-label={t.branchDialog.open}
          title={t.branchDialog.open}
          aria-haspopup="dialog"
          onClick={(e) => {
            // Safari leaves pointer-clicked buttons unfocused; Escape should return here.
            e.currentTarget.focus();
            onBranch(c.id, c.title);
          }}
        >
          <BranchIcon size={15} />
        </button>
        {groups.length > 0 && (
          // A native menu: works with the keyboard and on touch screens, where dragging does not.
          <span className="icon-button conv-move" title={moveLabel}>
            <FolderIcon size={15} />
            <select value={current ?? ''} aria-label={moveLabel} onChange={(e) => void move(c.id, e.target.value || null)}>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
              <option value="">{t.sidebar.otherGroup}</option>
            </select>
          </span>
        )}
        <button
          type="button"
          className="icon-button danger conv-delete"
          aria-label={t.sidebar.deleteConversation}
          title={t.sidebar.deleteConversation}
          onClick={() => onDelete(c)}
        >
          <TrashIcon size={15} />
        </button>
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
      {making && <TaskGroupDialog group={making} onClose={() => setMaking(null)} onDone={onChanged} />}
      {/* No chats yet (9.3): one sentence; its action is New chat, right above it. */}
      {empty && (
        <div className="sidebar-empty pad">
          <p className="muted small">{t.sidebar.empty}</p>
        </div>
      )}
      {pinned.length > 0 &&
        (() => {
          // Not a drop target: a conversation is pinned with its pin.
          const isCollapsed = collapsed.has(PINNED_KEY);
          const status = isCollapsed ? groupStatus(pinned, seen) : undefined;
          return (
            <section className="conv-group conv-pinned" aria-label={t.sidebar.pinned}>
              <div className="group-head">
                <button type="button" className="group-toggle" aria-expanded={!isCollapsed} onClick={() => toggle(PINNED_KEY)}>
                  <span className={`group-chevron ${isCollapsed ? '' : 'open'}`}>
                    <ChevronIcon size={14} />
                  </span>
                  <span className="group-name">{t.sidebar.pinned}</span>
                  <span className="group-count">{pinned.length}</span>
                  {status && <StatusDot status={status} title={t.sidebar.status[status]} />}
                </button>
              </div>
              {!isCollapsed &&
                pinned.map((c) => (
                  <div key={c.id} className="conv-node">
                    {conversationRow(c, undefined, 0)}
                  </div>
                ))}
            </section>
          );
        })()}
      {!empty &&
        sections.map((section) => {
          const key = sectionKey(section);
          const { group } = section;
          const name = group?.name ?? t.sidebar.otherGroup;
          const isCollapsed = collapsed.has(key);
          const status = isCollapsed ? groupStatus(section.conversations, seen) : undefined;
          return (
            <section key={key} className={`conv-group ${over === key ? 'drop-over' : ''}`} aria-label={name} {...dropProps(section)}>
              {group && renaming === group.id ? (
                <GroupNameField initial={group.name} onSave={(n) => rename(group, n)} onCancel={() => setRenaming(null)} />
              ) : (
                <div className="group-head">
                  <button type="button" className="group-toggle" aria-expanded={!isCollapsed} onClick={() => toggle(key)}>
                    <span className={`group-chevron ${isCollapsed ? '' : 'open'}`}>
                      <ChevronIcon size={14} />
                    </span>
                    {group?.task && (
                      <span className="group-task" title={t.taskGroup.label}>
                        <BoardIcon size={13} />
                        <span className="visually-hidden">{t.taskGroup.label}</span>
                      </span>
                    )}
                    <span className="group-name">{name}</span>
                    <span className="group-count">{section.conversations.length}</span>
                    {status && <StatusDot status={status} title={t.sidebar.status[status]} />}
                  </button>
                  {group && (
                    <>
                      <button
                        type="button"
                        className="icon-button group-action"
                        onClick={() => setRenaming(group.id)}
                        aria-label={t.sidebar.renameGroup}
                        title={t.sidebar.renameGroup}
                      >
                        <PencilIcon size={14} />
                      </button>
                      <button
                        type="button"
                        className="icon-button group-action danger"
                        onClick={() => remove(group)}
                        aria-label={t.sidebar.deleteGroup}
                        title={t.sidebar.deleteGroup}
                      >
                        <TrashIcon size={14} />
                      </button>
                      {group.task ? (
                        <a
                          className="icon-button group-action group-board"
                          href={`#/task/${encodeURIComponent(group.id)}`}
                          aria-label={t.taskGroup.openBoard(group.name)}
                          title={t.taskGroup.openBoard(group.name)}
                        >
                          <BoardIcon size={14} />
                        </a>
                      ) : (
                        <button
                          type="button"
                          className="icon-button group-action"
                          onClick={(e) => {
                            e.currentTarget.focus();
                            setMaking(group);
                          }}
                          aria-label={t.taskGroup.make}
                          aria-haspopup="dialog"
                          title={t.taskGroup.make}
                        >
                          <BoardIcon size={14} />
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
              {!isCollapsed &&
                (section.trees.length ? (
                  section.trees.map((tree) => renderNode(tree))
                ) : (
                  <p className="group-empty">{t.sidebar.dropHere}</p>
                ))}
            </section>
          );
        })}
    </>
  );
}

/**
 * A conversation's state in the sidebar, or the most urgent of a folded group's or branch's: a dot in
 * its colour, or while agents reply, the app's loader (the Logo turning) in the dot's place. With a
 * `title` it says the state on hover; without one, the row says it.
 */
function StatusDot({ status, title }: { status: ConvStatus; title?: string }) {
  return (
    <span className={`status-dot ${status}`} title={title} aria-hidden={title === undefined ? true : undefined}>
      {status === 'running' && <LogoSpinner size={12} />}
    </span>
  );
}
