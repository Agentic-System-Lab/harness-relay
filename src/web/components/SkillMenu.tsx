import { Fragment, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { SKILL_MENU_LIMITS, type ConversationSettings, type SkillMenu, type SkillMenuGroup } from '../../shared/types';
import { api } from '../api';
import { useT } from '../i18n';
import { scrollInContainer } from '../scroll';
import {
  addPick,
  insertSkill,
  nameParts,
  pickOf,
  skillRoute,
  skillRows,
  slashToken,
  typedPicks,
  withoutPicks,
  type SkillPick,
  type SkillRow,
} from '../skills';
import { PROVIDER_COLOR } from '../util';

/*
 * The `/` menu of a text box (the message box, New chat, New automation, New project): its skills loaded when the
 * user first types `/` where a skill's name may start, the rows for what follows it, the keys that move in it and
 * pick, and the skills picked, which last while their `/name` stays in the text. The logic is `src/web/skills.ts`.
 */

/** A box's skills: those picked (kept by the box, or its form's draft), and where the menu's come from. */
export interface SkillBox {
  picks: SkillPick[];
  onPicks: (picks: SkillPick[]) => void;
  /** The menu's skills; none: no menu. */
  load?: (signal: AbortSignal) => Promise<SkillMenu>;
  /** What the menu is for (the team, or a new chat's folders and permission): asked again when it changes, or a while after. */
  loadKey: string;
  /** A skill can be picked now (`skillsAllowed()` in a chat; a form always). */
  enabled: boolean;
  /**
   * Several picks go to the team the lead member designs for them: now (`true`), or, in an existing chat's automation,
   * when it is saved with a set it did not have (`'save'`); `false`: the automation's saved set, which goes to the
   * chat's team, each with its member.
   */
  design: boolean | 'save';
}

interface Options {
  box?: SkillBox;
  text: string;
  caret: number;
  /** Another menu (the @mentions') is open: this one waits. */
  blocked?: boolean;
  /** The groups the message is for (the message box: the members it @mentions, or the one a follow-up goes to). */
  target?: (groups: readonly SkillMenuGroup[]) => SkillMenuGroup[];
  /** The text once a row is picked, and where the caret goes (the box focused again). */
  apply: (text: string, caret: number) => void;
}

export interface SkillMenuState {
  /** Rows are shown: the arrows, Enter, Tab and Escape are the menu's. */
  open: boolean;
  /** The menu, or a line in its place while it loads, failed or is full; null otherwise. */
  list: ReactNode;
  /** The keys the menu takes, before the box's own; true when it took this one. */
  onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  /** The text changed: the menu opens again and starts at its first row. */
  onInput: () => void;
  /** The picks still typed in the text. */
  picks: SkillPick[];
  /** Picked while they cannot go now (the team started meanwhile): they wait, and nothing is sent. */
  waits: boolean;
  /** Takes every picked `/name` out of the text and forgets the picks. */
  drop: () => void;
}

export function useSkillMenu({ box, text, caret, blocked = false, target, apply }: Options): SkillMenuState {
  const t = useT();
  const [pick, setPick] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [loaded, setLoaded] = useState<{ key: string; at: number; menu?: SkillMenu; error?: string }>();
  const loading = useRef<AbortController>(undefined);
  const picks = box ? typedPicks(text, box.picks) : [];
  const full = picks.length >= SKILL_MENU_LIMITS.perMessage;
  const slash = box?.load && box.enabled && !dismissed && !blocked ? slashToken(text.slice(0, caret)) : undefined;
  const key = box?.loadKey ?? '';
  const wants = Boolean(slash) && !full;
  const load = box?.load;
  useEffect(() => {
    if (!wants || !load) return;
    // Asked again when what it is for changed, or a while after the last time (the library or a CLI may have changed).
    if (loaded?.key === key && Date.now() - loaded.at < 30_000) return;
    if (loading.current) return;
    const ctrl = new AbortController();
    loading.current = ctrl;
    load(ctrl.signal)
      .then((menu) => setLoaded({ key, at: Date.now(), menu }))
      .catch((e: Error) => {
        if (!ctrl.signal.aborted) setLoaded({ key, at: Date.now(), error: e.message });
      })
      .finally(() => {
        if (loading.current === ctrl) loading.current = undefined;
      });
  }, [wants, key, load, loaded]);
  useEffect(() => () => loading.current?.abort(), []);
  // A pick lasts while its `/name` stays in the text.
  const onPicks = box?.onPicks;
  const stale = box ? box.picks.length !== picks.length : false;
  useEffect(() => {
    if (stale && onPicks) onPicks(picks);
  }, [stale, onPicks, picks]);

  const menu = loaded?.key === key ? loaded.menu : undefined;
  const groups = slash && menu ? (target ? target(menu.groups) : menu.groups) : [];
  const rows = slash && menu && !full ? skillRows(groups, slash.query, picks) : [];
  const unknown = groups.filter((g) => g.unknown).map((g) => g.name);
  // While it loads (or failed), a line in its place; full, a line saying so; with no skill matching, nothing.
  const note = !slash
    ? ''
    : full
      ? t.composer.skills.most(SKILL_MENU_LIMITS.perMessage)
      : !menu
        ? loaded?.key === key && loaded.error
          ? t.composer.skills.failed(loaded.error)
          : t.composer.skills.loading
        : '';
  const open = rows.length > 0;
  const choose = (row: SkillRow) => {
    if (!box) return;
    const next = insertSkill(text, caret, row.skill.name);
    box.onPicks(addPick(picks, pickOf(row)));
    setPick(0);
    apply(next.text, next.caret);
  };
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    scrollInContainer(listRef.current?.querySelector('li.on'), { block: 'nearest', container: listRef.current });
  }, [pick, open]);

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!open && !(note && e.key === 'Escape')) return false;
    if (open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      setPick((p) => (p + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length);
      return true;
    }
    if (open && (e.key === 'Enter' || e.key === 'Tab')) {
      e.preventDefault();
      choose(rows[Math.min(pick, rows.length - 1)]!);
      return true;
    }
    if (e.key === 'Escape') {
      // The menu closes; a dialog around the box stays open.
      e.preventDefault();
      e.stopPropagation();
      setDismissed(true);
      return true;
    }
    return false;
  };

  const list =
    open || note ? (
      <ul className="mention-menu skill-menu" role="listbox" aria-label={t.composer.skills.menuLabel} ref={listRef}>
        {note ? (
          <li className="skill-menu-note muted small" aria-disabled>
            {note}
          </li>
        ) : (
          rows.map((row, i) => (
            <li
              key={row.key}
              role="option"
              aria-selected={i === pick}
              className={i === pick ? 'on' : ''}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(row);
              }}
              style={{ ['--accent' as string]: PROVIDER_COLOR[row.group.provider] }}
              title={row.skill.description}
            >
              <strong className="skill-name">
                /
                {/* A name too long for its row wraps after a `-`, `_`, `:` or `.` first (the CSS within a part only when one still does not fit). */}
                {nameParts(row.skill.name).map((part, i) => (
                  <Fragment key={i}>
                    {i > 0 && <wbr />}
                    {part}
                  </Fragment>
                ))}
              </strong>
              <span className={`skill-source ${row.skill.source}`}>{t.composer.skills.sources[row.skill.source]}</span>
              <span className="skill-agent muted small">
                {row.group.agentId && !row.group.lead ? `@${row.group.name}` : row.group.name}
              </span>
              {row.description && <span className="skill-desc muted small">{row.description}</span>}
            </li>
          ))
        )}
        {open && unknown.length > 0 && (
          <li className="skill-menu-note muted small" aria-disabled>
            {t.composer.skills.unknown(unknown.join(t.common.listSeparator), unknown.length)}
          </li>
        )}
      </ul>
    ) : null;

  return {
    open,
    list,
    onKeyDown,
    onInput: () => {
      setDismissed(false);
      setPick(0);
    },
    picks,
    waits: picks.length > 0 && Boolean(box && !box.enabled),
    drop: () => {
      if (!box) return;
      const next = withoutPicks(text, picks);
      box.onPicks([]);
      apply(next, Math.min(caret, next.length));
    },
  };
}

/**
 * The line below (or above) a box with skills picked: where the message goes (one skill straight to its member;
 * several to the team the lead member designs, now or when an automation is saved, or to the chat's team, each with
 * its member), or that it waits for the team, and Cancel, which takes the picks out of the text.
 */
export function SkillLine({
  picks,
  design,
  waits,
  disabled,
  onCancel,
  className = 'follow-up-route',
}: {
  picks: readonly SkillPick[];
  design: boolean | 'save';
  waits: boolean;
  disabled?: boolean;
  onCancel: () => void;
  className?: string;
}) {
  const t = useT();
  const s = t.composer.skills;
  const route = skillRoute(picks, design !== false, t.common.listSeparator);
  if (!route) return null;
  const named = route.kind === 'one' ? `/${route.skill}` : route.skills;
  return (
    <div className={className}>
      <span role="status">
        {waits
          ? s.waits(named)
          : route.kind === 'one'
            ? s.route(route.skill, route.who)
            : route.kind === 'design'
              ? design === 'save'
                ? s.designOnSave(route.skills)
                : s.design(route.skills)
              : s.members(route.skills, route.who.join(t.common.listSeparator))}
      </span>
      {/* A secondary small button, as the forms' other buttons are: it takes the picks out, the words stay. */}
      <button type="button" className="ghost small-button skill-cancel" disabled={disabled} onClick={onCancel}>
        <span>{picks.length > 1 ? s.cancelAll : s.cancel}</span>
      </button>
    </div>
  );
}

/**
 * The skills of a chat not made yet (New chat, New automation, New project): the menu a chat with no team lists in
 * its folders and with its permission (`POST /api/new-chat/skills`), each skill for a CLI, several going to the
 * team the lead member designs.
 */
export function newChatSkills(
  settings: Partial<Pick<ConversationSettings, 'cwd' | 'extraCwds'>> & Pick<ConversationSettings, 'permission'>,
  picks: SkillPick[],
  onPicks: (picks: SkillPick[]) => void,
  enabled = true,
  leadKey = '',
): SkillBox {
  const where = { cwd: settings.cwd, extraCwds: settings.extraCwds ?? [], permission: settings.permission };
  return {
    picks,
    onPicks,
    load: (signal) => api.newChatSkills(where, signal),
    loadKey: JSON.stringify({ where, leadKey }),
    enabled,
    design: true,
  };
}
