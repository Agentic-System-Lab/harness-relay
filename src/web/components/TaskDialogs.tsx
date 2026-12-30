import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  GROUP_LIMITS,
  PERMISSION_LEVELS,
  PROJECT_EXTRA_ROOT_UNSHARED,
  TASK_LIMITS,
  TASK_REVIEWS,
  levelSettings,
  projectRootsOf,
  type ConversationGroup,
  type ConversationSummary,
  type PermissionLevel,
  type ProjectStart,
  type TaskBoard,
  type TaskReview,
  type TechDepth,
} from '../../shared/types';
import type { DraftApp } from '../../shared/apps';
import { ApiError, api, orCreateCwd } from '../api';
import type { DraftAppStatus } from '../draftAppStatus';
import { taskWithApps } from '../draftApps';
import { useDraftApps } from '../useDraftApps';
import { readUploads, type PendingFile } from './MessageFiles';
import { TaskInput } from './TaskInput';
import { CwdInput } from './CwdInput';
import { navigate } from '../App';
import { useI18n, useT } from '../i18n';
import { siteDocUrl } from '../siteDocs';
import { normalizeProjectStart, projectStartOptions, type TaskMove } from '../taskGroups';
import { ExternalIcon } from './icons';
import { DialogClose, DialogShell } from './DialogShell';
import { LeadReviewOption, TechDepthOption } from './TeamEditor';
import { BudgetFields } from './BudgetFields';
import { budgetToDraft, parseBudgetDraft, sameBudget } from '../budget';
import { useDiscardGuard } from './DiscardConfirm';
import { useDialog } from './useDialog';
import '../taskBoard.css';

/**
 * Making a sidebar group a task group, a project (design §10.1): what changes for the agents of its chats, and the
 * goal, which it needs (the one it had before is offered again), its folder, the file permission of its tasks, how it
 * starts and how its tasks go on once done. Nothing changes until the user confirms. New project is a page of its own
 * (`NewProject.tsx`), with the same fields.
 */
export function TaskGroupDialog({
  group,
  existingChats = 0,
  appStatus,
  onClose,
  onDone,
}: {
  group: ConversationGroup;
  existingChats?: number;
  appStatus: DraftAppStatus;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t, lang } = useI18n();
  const k = t.taskGroup;
  const initial = group.task?.goal ?? group.keptGoal ?? '';
  const initialPermission: PermissionLevel = group.task?.permission ?? group.keptPermission ?? 'auto';
  const initialLeadReview = Boolean(group.task?.leadReview ?? group.keptLeadReview);
  const initialTechDepth: TechDepth | undefined = group.task?.techDepth ?? group.keptTechDepth;
  const [goal, setGoal] = useState(initial);
  const [permission, setPermission] = useState<PermissionLevel>(initialPermission);
  const [leadReview, setLeadReview] = useState(initialLeadReview);
  const [techDepth, setTechDepth] = useState<TechDepth | undefined>(initialTechDepth);
  const [globalTechDepth, setGlobalTechDepth] = useState<TechDepth>('balanced');
  useEffect(() => {
    let live = true;
    api.getSettings().then(
      (s) => {
        if (live && s.techDepth) setGlobalTechDepth(s.techDepth);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);
  const goalId = useId();
  const effectivePermission = levelSettings(permission, {}).permission;
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [apps, setApps] = useState<DraftApp[]>([]);
  const [error, setError] = useState('');
  const appChoices = useDraftApps(
    appStatus,
    apps,
    (next) => {
      setApps(next);
      setError('');
    },
    effectivePermission,
  );
  const fullGoal = taskWithApps(goal, apps, t);
  const overLimit = fullGoal.length > TASK_LIMITS.goalChars;
  const [busy, setBusy] = useState(false);
  /**
   * How it starts: clarify requirements with the lead member first by default on an empty group
   * (normalized to `review` when the group already holds conversations).
   */
  const [start, setStart] = useState<ProjectStart>('clarify');
  /** How its tasks go on once one finishes: automatically advancing (and auto-applying eligible task adjustments), by default. */
  const [review, setReview] = useState<TaskReview>('auto');
  const hasExistingChats = existingChats > 0;
  const startOptions = projectStartOptions(hasExistingChats);
  const initialStart = normalizeProjectStart('clarify', hasExistingChats);
  const effectiveStart = normalizeProjectStart(start, hasExistingChats);
  /**
   * Its folders (primary + optional extra folders), primary required: what it had as a project, else the server's
   * suggestion for its name (`GET /api/project-folder`), until the user chooses another (`chosen`); a suggested one
   * is made without asking.
   */
  const kept = group.task?.root ?? group.keptRoot;
  const keptExtra = group.task?.extraRoots ?? group.keptExtraRoots ?? [];
  const initialFolders = kept ? [kept, ...keptExtra] : [];
  const [root, setRoot] = useState<string[]>(initialFolders);
  const [chosen, setChosen] = useState(Boolean(kept));
  /** The server's suggestion for its name. */
  const [suggestion, setSuggestion] = useState('');
  const named = group.name;
  useEffect(() => {
    if (chosen || !named) return;
    let live = true;
    const wait = setTimeout(() => {
      api.projectFolder(named).then(
        (r) => live && setSuggestion(r.path),
        () => undefined,
      );
    }, 250);
    return () => {
      live = false;
      clearTimeout(wait);
    };
  }, [named, chosen]);
  const folders = chosen ? root : root.length ? root : suggestion ? [suggestion] : [];
  const folder = folders[0];
  const extraFolders = folders.slice(1);
  const ready = Boolean(fullGoal && !overLimit && !appChoices.checkingSelection && folder);

  const make = async () => {
    if (busy || !ready || !folder) return;
    setBusy(true);
    setError('');
    const id = group.id;
    try {
      const attachments = await readUploads(files, t.composer.readFailed);
      await orCreateCwd(
        async (create) => {
          await appChoices.verify();
          return api.setTaskGroup(id, true, fullGoal, folder, create || !chosen, attachments, permission, {
            ...(extraFolders.length || keptExtra.length ? { extraRoots: extraFolders } : {}),
            leadReview,
            techDepth: techDepth ?? null,
            review,
            start: normalizeProjectStart(effectiveStart, hasExistingChats),
          });
        },
        (missing) => confirm(k.confirmCreateRoot(missing)),
      );
    } catch (e) {
      setError(k.makeFailed((e as Error).message));
      setBusy(false);
      return;
    }
    // Re-check authoritative server-side thread count, so concurrent moves between opening the dialog and
    // confirming cannot misroute planning vs initial adjustment review.
    let actualHasExisting = hasExistingChats;
    const board = await api.taskBoard(id).catch(() => undefined);
    if (board) actualHasExisting = board.threads.length > 0;
    const finalStart = normalizeProjectStart(effectiveStart, actualHasExisting);
    if (actualHasExisting) {
      // A group with chats: the lead reviews the goal, current files and existing chats to propose adjustments and
      // new tasks for the user to select and apply.
      if (finalStart !== 'manual') await api.reviewProject(id, null, '', true).catch(() => undefined);
    } else if (finalStart === 'clarify') {
      const res = await api.startProjectClarification(id).catch(() => undefined);
      onDone();
      onClose();
      if (res) navigate({ page: 'chat', id: res.conversationId });
      else navigate({ page: 'task', id });
      return;
    } else if (finalStart !== 'manual') {
      // The plan is made in the background; its board shows it (and a failure to start it, with Plan again).
      await api.planProject(id, finalStart).catch(() => undefined);
    }
    onDone();
    onClose();
    navigate({ page: 'task', id, ...(actualHasExisting && finalStart !== 'manual' ? { adjustments: true } : {}) });
  };

  return (
    <DialogShell
      title={k.makeTitle(group.name)}
      onClose={onClose}
      dirty={
        goal.trim() !== initial ||
        Boolean(files.length || apps.length) ||
        folders.length !== initialFolders.length ||
        folders.some((d, i) => d !== initialFolders[i]) ||
        permission !== initialPermission ||
        leadReview !== initialLeadReview ||
        techDepth !== initialTechDepth ||
        effectiveStart !== initialStart ||
        review !== 'auto'
      }
      closeDisabled={busy}
      portal
      className="task-dialog"
      footer={(close) => (
        <>
          <button type="button" className="ghost" onClick={close} disabled={busy}>
            {t.common.cancel}
          </button>
          <button type="button" className="primary relay-dialog-primary" disabled={busy || !ready} onClick={() => void make()}>
            {k.make}
          </button>
        </>
      )}
    >
      <p className="relay-dialog-intro">{k.makeIntro}</p>
      <ul className="task-dialog-list">
        {k.makeEffects.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {/* A group with chats: what they hold may reach the other chats' members (New project, with none, needs no warning). */}
      {hasExistingChats && (
        <p className="task-dialog-risk" role="note">
          {k.makeRisk}
        </p>
      )}
      <div className="task-dialog-field">
        <div className="task-dialog-label-row">
          <label className="task-dialog-label" htmlFor={goalId}>
            {k.goalLabel}
          </label>
          <a className="small task-goal-guide-link" href={siteDocUrl(lang, 'projectGoal')} target="_blank" rel="noreferrer">
            <span className="task-link-text">{k.goalExamplesLink}</span>
            <span className="task-link-icon" aria-hidden="true">
              <ExternalIcon size={13} />
            </span>
          </a>
        </div>
        <span className="muted small" id={goalId + '-help'}>
          {k.goalHelp}
        </span>
        <TaskInput
          id={goalId}
          data-autofocus
          aria-describedby={overLimit ? goalId + '-limit' : goalId + '-help'}
          aria-invalid={overLimit || undefined}
          creation
          settingsInNewTab
          disabled={busy}
          text={goal}
          rows={3}
          maxLength={TASK_LIMITS.goalChars}
          placeholder={k.goalPlaceholder}
          onText={(next) => {
            setGoal(next);
            setError('');
          }}
          files={files}
          onFiles={(next) => {
            setFiles(next);
            setError('');
          }}
          apps={appChoices.selection}
        />
        {overLimit && (
          <p className="group-error" role="alert" id={goalId + '-limit'}>
            {k.goalTooLong(TASK_LIMITS.goalChars)}
          </p>
        )}
      </div>
      <ProjectFolderField
        id="project-root"
        value={folders}
        lockedCount={kept ? 1 : 0}
        onChange={(next) => {
          const guarded = kept && next[0] !== kept ? [kept, ...next.filter((d) => d !== kept)] : next;
          setRoot(guarded);
          setChosen(true);
          setError('');
        }}
      />
      <PermissionField
        value={permission}
        disabled={busy}
        onChange={(p) => {
          setPermission(p);
          setError('');
        }}
      />
      <LeadReviewOption
        enabled={leadReview}
        disabled={busy}
        onChange={(on) => {
          setLeadReview(on);
          setError('');
        }}
      />
      <TechDepthOption
        value={techDepth}
        inherited={globalTechDepth}
        disabled={busy}
        help={t.techDepth.projectHelp}
        onChange={(d) => {
          setTechDepth(d);
          setError('');
        }}
      />
      <StartField value={effectiveStart} options={startOptions} existing={hasExistingChats} onChange={setStart} />
      <ReviewField value={review} disabled={busy} onChange={setReview} />
      {error && (
        <p className="group-error" role="alert">
          {error}
        </p>
      )}
    </DialogShell>
  );
}

/** A project's default file permission for its new tasks (`TaskGroupInfo.permission`), full access confirmed first. */
export function PermissionField({
  value,
  disabled,
  help,
  onChange,
}: {
  value: PermissionLevel;
  disabled?: boolean;
  /** What a change does, said below the level's own hint (Project settings). */
  help?: string;
  onChange: (value: PermissionLevel) => void;
}) {
  const t = useT();
  const id = useId();
  return (
    <div className="task-dialog-field">
      <span className="task-dialog-label" id={id}>
        {t.team.permission}
      </span>
      <div className="segmented wide levels" role="group" aria-labelledby={id}>
        {PERMISSION_LEVELS.map((p) => (
          <button
            key={p}
            type="button"
            disabled={disabled}
            className={`${value === p ? 'on' : ''} ${p === 'full' ? 'danger' : ''}`}
            aria-pressed={value === p}
            onClick={() => {
              if (p === 'full' && value !== 'full' && !confirm(t.team.fullInProject)) return;
              onChange(p);
            }}
          >
            {t.permissions[p].label}
          </button>
        ))}
      </div>
      <span className={`small ${value === 'full' ? 'danger-text' : 'muted'}`}>{t.permissions[value].hint}</span>
      {value !== 'read-only' && <span className="small muted">{t.team.gitInitNote}</span>}
      {help && <span className="small muted">{help}</span>}
    </div>
  );
}

/** How a project starts (`ProjectStart`): a new or empty one's four ways, or one with tasks' two (`existing`). */
export function StartField({
  value,
  options,
  existing,
  disabledOptions,
  help,
  onChange,
}: {
  value: ProjectStart;
  options: readonly ProjectStart[];
  existing: boolean;
  disabledOptions?: ReadonlySet<ProjectStart>;
  help?: string;
  onChange: (value: ProjectStart) => void;
}) {
  const k = useT().taskGroup;
  const name = useId();
  return (
    <fieldset className="task-start-choice">
      <legend className="task-dialog-label">{k.start.legend}</legend>
      {help && <span className="muted small task-choice-help">{help}</span>}
      {options.map((s) => {
        const copy = existing ? (s === 'review' ? k.start.convertReview : k.start.convertManual) : k.start[s];
        const disabled = Boolean(disabledOptions?.has(s));
        return (
          <label key={s}>
            <input type="radio" name={name} value={s} checked={value === s} disabled={disabled} onChange={() => onChange(s)} />
            <span>
              <span className="task-start-label">{copy.label}</span>
              <span className="muted small">{copy.hint}</span>
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}

/** How a project's tasks go on once one finishes (`TaskReview`): going on automatically (the default), or reviewing each one first. */
export function ReviewField({
  value,
  disabled,
  help,
  changed,
  onChange,
}: {
  value: TaskReview;
  disabled?: boolean;
  /** What changing it does (Project settings): `changed`, what the change made does, set apart. */
  help?: string;
  changed?: boolean;
  onChange: (value: TaskReview) => void;
}) {
  const k = useT().taskGroup;
  const name = useId();
  return (
    <fieldset className="task-start-choice task-review-choice">
      <legend className="task-dialog-label">{k.review.legend}</legend>
      {TASK_REVIEWS.map((r) => (
        <label key={r}>
          <input type="radio" name={name} value={r} checked={value === r} disabled={disabled} onChange={() => onChange(r)} />
          <span>
            <span className="task-start-label">{k.review[r].label}</span>
            <span className="muted small">{k.review[r].hint}</span>
          </span>
        </label>
      ))}
      {help && (
        <span className={`small task-choice-help ${changed ? 'changed' : 'muted'}`} role="status">
          {help}
        </span>
      )}
    </fieldset>
  );
}

/**
 * Project settings (the button beside Files at the top of a project's page), a drawer from the side as a chat's team
 * settings are: its name, goal, default file permission for new tasks, how it starts and its task review, each with
 * what changing it does to the tasks that follow. Saved together; a changed way to start then asks the lead member to
 * plan (or, with tasks, to suggest changes).
 */
export function ProjectSettingsDrawer({
  board,
  globalTechDepth,
  onClose,
  onDone,
}: {
  board: TaskBoard;
  globalTechDepth?: TechDepth;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t, lang } = useI18n();
  const [fetchedGlobalTechDepth, setFetchedGlobalTechDepth] = useState<TechDepth>(globalTechDepth ?? 'balanced');
  useEffect(() => {
    if (globalTechDepth) {
      setFetchedGlobalTechDepth(globalTechDepth);
      return;
    }
    let live = true;
    api.getSettings().then(
      (s) => {
        if (live && s.techDepth) setFetchedGlobalTechDepth(s.techDepth);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [globalTechDepth]);
  const k = t.taskGroup;
  const s = k.settings;
  const nameId = useId();
  const goalId = useId();
  const foldersId = useId();
  const headingId = useId();
  const drawer = useRef<HTMLElement>(null);
  const hasTasks = board.threads.some((th) => th.role !== 'discovery');
  const clarifyLocked = Boolean(board.clarificationPending);
  const lockedStarts = clarifyLocked ? new Set<ProjectStart>(['review', 'auto', 'manual']) : undefined;
  const startOptions = projectStartOptions(hasTasks);
  const initialStart = normalizeProjectStart(board.start ?? 'manual', hasTasks);
  const initialPermission: PermissionLevel = board.permission ?? 'auto';
  const initialLeadReview = Boolean(board.leadReview);
  const initialTechDepth: TechDepth | undefined = board.techDepth;
  const initialReview: TaskReview = board.review ?? 'auto';
  const initialFolders = projectRootsOf(board);
  const [name, setName] = useState(board.name);
  const [goal, setGoal] = useState(board.goal);
  const [folders, setFolders] = useState<string[]>(initialFolders);
  const [permission, setPermission] = useState<PermissionLevel>(initialPermission);
  const [leadReview, setLeadReview] = useState(initialLeadReview);
  const [techDepth, setTechDepth] = useState<TechDepth | undefined>(initialTechDepth);
  const [start, setStart] = useState<ProjectStart>(initialStart);
  const [review, setReview] = useState<TaskReview>(initialReview);
  const [budgetDraft, setBudgetDraft] = useState(() => budgetToDraft(board.budget));
  const parsedBudget = parseBudgetDraft(budgetDraft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const trimmedName = name.trim();
  const trimmedGoal = goal.trim();
  const nextExtraRoots = board.root ? folders.slice(1) : [];
  const prevExtraRoots = board.extraRoots ?? [];
  const changed = {
    name: trimmedName !== board.name,
    goal: trimmedGoal !== board.goal.trim(),
    folders:
      Boolean(board.root) && (nextExtraRoots.length !== prevExtraRoots.length || nextExtraRoots.some((d, i) => d !== prevExtraRoots[i])),
    permission: permission !== initialPermission,
    leadReview: leadReview !== initialLeadReview,
    techDepth: techDepth !== initialTechDepth,
    start: start !== initialStart,
    review: review !== initialReview,
    budget: !parsedBudget.error && !sameBudget(parsedBudget.value, board.budget),
  };
  const dirty = Object.values(changed).some(Boolean) || Boolean(parsedBudget.error);
  const startBlocked = Boolean(changed.start && lockedStarts?.has(start));
  const ready = Boolean(trimmedName && trimmedGoal) && !parsedBudget.error && !startBlocked && dirty;

  const save = async () => {
    if (busy || !ready) return;
    setBusy(true);
    setError('');
    try {
      if (changed.name) await api.renameGroup(board.groupId, trimmedName);
      if (
        changed.goal ||
        changed.folders ||
        changed.permission ||
        changed.leadReview ||
        changed.techDepth ||
        changed.start ||
        changed.review ||
        changed.budget
      ) {
        const submitTask = (createRoot: boolean, confirmRemoveExtraRoots = false) =>
          api.setTaskGroup(
            board.groupId,
            true,
            changed.goal ? trimmedGoal : undefined,
            undefined,
            createRoot,
            undefined,
            changed.permission ? permission : undefined,
            {
              ...(changed.folders ? { extraRoots: nextExtraRoots } : {}),
              ...(confirmRemoveExtraRoots ? { confirmRemoveExtraRoots: true } : {}),
              ...(changed.leadReview ? { leadReview } : {}),
              ...(changed.techDepth ? { techDepth: techDepth ?? null } : {}),
              ...(changed.review ? { review } : {}),
              ...(changed.start ? { start } : {}),
              ...(changed.budget ? { budget: parsedBudget.value ?? null } : {}),
            },
          );
        let confirmedRemove = false;
        await orCreateCwd(
          async (create) => {
            try {
              return await submitTask(create, confirmedRemove);
            } catch (err) {
              if (
                changed.folders &&
                !confirmedRemove &&
                err instanceof ApiError &&
                err.code === PROJECT_EXTRA_ROOT_UNSHARED &&
                confirm(s.confirmRemoveExtraRoots(err.message))
              ) {
                confirmedRemove = true;
                return await submitTask(create, true);
              }
              throw err;
            }
          },
          (missing) => confirm(k.confirmCreateRoot(missing)),
        );
      }
      // A new way to start: the lead member plans now (with tasks, it suggests changes for the user to decide on).
      let clarifyChatId: string | undefined;
      if (changed.start && start !== 'manual') {
        if (hasTasks) await api.reviewProject(board.groupId, board.adjustmentPlan?.version ?? null, '');
        else if (start === 'clarify') clarifyChatId = (await api.startProjectClarification(board.groupId)).conversationId;
        else await api.planProject(board.groupId, start === 'auto' ? 'auto' : 'review');
      }
      onDone();
      onClose();
      if (clarifyChatId) navigate({ page: 'chat', id: clarifyChatId });
      return;
    } catch (e) {
      setError(s.saveFailed((e as Error).message));
      setBusy(false);
      onDone();
      return;
    }
  };

  // Escape, Close, a click beside it, Cancel: asked first while something typed would be lost; never while it saves.
  const { requestClose, confirm: discard } = useDiscardGuard(drawer, dirty, onClose);
  const close = () => {
    if (!busy) requestClose();
  };
  useDialog(drawer, close);

  return createPortal(
    <>
      <div className="drawer-scrim" onClick={close}>
        <aside
          ref={drawer}
          className="drawer project-settings-drawer"
          role="dialog"
          aria-modal="true"
          aria-labelledby={headingId}
          tabIndex={-1}
          onClick={(e) => e.stopPropagation()}
        >
          <header className="drawer-head">
            <h2 id={headingId}>{s.open}</h2>
            <DialogClose disabled={busy} onClick={close} />
          </header>
          <p className="muted small">{s.intro(board.name)}</p>
          <div className="task-dialog-field">
            <label className="task-dialog-label" htmlFor={nameId}>
              {k.nameLabel}
            </label>
            <span className="muted small" id={nameId + '-help'}>
              {s.nameHelp}
            </span>
            <input
              id={nameId}
              data-autofocus
              required
              value={name}
              maxLength={GROUP_LIMITS.maxName}
              aria-describedby={nameId + '-help'}
              disabled={busy}
              onChange={(e) => {
                setName(e.target.value);
                setError('');
              }}
            />
          </div>
          <div className="task-dialog-field">
            <div className="task-dialog-label-row">
              <label className="task-dialog-label" htmlFor={goalId}>
                {k.goalLabel}
              </label>
              <a className="small task-goal-guide-link" href={siteDocUrl(lang, 'projectGoal')} target="_blank" rel="noreferrer">
                <span className="task-link-text">{k.goalExamplesLink}</span>
                <span className="task-link-icon" aria-hidden="true">
                  <ExternalIcon size={13} />
                </span>
              </a>
            </div>
            <span className="muted small" id={goalId + '-help'}>
              {hasTasks ? s.goalHelp : s.goalHelpNoTasks}
            </span>
            <textarea
              id={goalId}
              required
              rows={4}
              value={goal}
              maxLength={TASK_LIMITS.goalChars}
              placeholder={k.goalPlaceholder}
              aria-describedby={goalId + '-help'}
              disabled={busy}
              onChange={(e) => {
                setGoal(e.target.value);
                setError('');
              }}
            />
          </div>
          {board.root && (
            <ProjectFolderField
              id={foldersId}
              value={folders}
              lockedCount={1}
              help={s.foldersHelp}
              onChange={(next) => {
                setFolders(next.length ? next : [board.root!]);
                setError('');
              }}
            />
          )}
          <PermissionField
            value={permission}
            disabled={busy}
            help={s.permissionHelp}
            onChange={(p) => {
              setPermission(p);
              setError('');
            }}
          />
          <LeadReviewOption
            enabled={leadReview}
            disabled={busy}
            help={s.leadReviewHelp}
            onChange={(on) => {
              setLeadReview(on);
              setError('');
            }}
          />
          <TechDepthOption
            value={techDepth}
            inherited={fetchedGlobalTechDepth}
            disabled={busy}
            help={t.techDepth.projectHelp}
            onChange={(d) => {
              setTechDepth(d);
              setError('');
            }}
          />
          <BudgetFields
            value={budgetDraft}
            disabled={busy}
            error={parsedBudget.error}
            onChange={(next) => {
              setBudgetDraft(next);
              setError('');
            }}
          />
          <StartField
            value={start}
            options={startOptions}
            existing={hasTasks}
            disabledOptions={lockedStarts}
            help={clarifyLocked ? k.discovery.settingsClarifyLock : s.startHelp}
            onChange={setStart}
          />
          <ReviewField
            value={review}
            disabled={busy}
            help={changed.review ? (review === 'auto' ? s.reviewToAuto : s.reviewToManual) : s.reviewHelp}
            changed={changed.review}
            onChange={setReview}
          />
          <footer className="drawer-foot">
            {error && (
              <span className="error-line" role="alert">
                {error}
              </span>
            )}
            <button type="button" className="ghost" onClick={close} disabled={busy}>
              {t.common.cancel}
            </button>
            <button type="button" className="primary" disabled={busy || !ready} onClick={() => void save()}>
              {t.common.save}
            </button>
          </footer>
        </aside>
      </div>
      {discard}
    </>,
    document.body,
  );
}

/**
 * The warning before a move takes a chat (and its branches) into or out of a task group: what its agents
 * will see and share, or stop seeing, and what is left behind. Cancel is the safe answer and takes the focus.
 */
export function TaskMoveDialog({ move, onCancel, onConfirm }: { move: TaskMove; onCancel: () => void; onConfirm: () => Promise<void> }) {
  const t = useT();
  const k = t.taskGroup;
  const [busy, setBusy] = useState(false);
  const { leaves, joins } = move;
  const title =
    leaves && joins
      ? k.moveAcrossTitle(move.title, leaves.name, joins.name)
      : joins
        ? k.moveIntoTitle(move.title, joins.name)
        : k.moveOutTitle(move.title, leaves!.name);
  const action = leaves && joins ? k.moveAcross : joins ? k.moveInto : k.moveOut;

  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogShell
      title={title}
      onClose={onCancel}
      closeDisabled={busy}
      portal
      className="task-dialog task-move-dialog"
      footer={(close) => (
        <>
          <button type="button" className="ghost" data-autofocus onClick={close} disabled={busy}>
            {t.common.cancel}
          </button>
          <button type="button" className="primary relay-dialog-primary" disabled={busy} onClick={() => void confirm()}>
            {action}
          </button>
        </>
      )}
    >
      {leaves && (
        <ul className="task-dialog-list" aria-label={k.moveOut}>
          {k.outRisks(leaves.name).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {joins && (
        <ul className="task-dialog-list" aria-label={k.moveInto}>
          {k.intoRisks(joins.name).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {(move.family > 1 || move.running) && (
        <p className="task-dialog-risk" role="note">
          {[move.family > 1 ? k.familyNote(move.family) : '', move.running ? k.runningNote : ''].filter(Boolean).join(' ')}
        </p>
      )}
    </DialogShell>
  );
}

/**
 * Deleting a group or a project (its ⋯ menu's last item): what goes with it (a project's board and messages),
 * and whether its chats go too (unticked: they go back to Chats). Ticked, the chats are deleted with what
 * their worktrees hold that was not applied or shared, those at work stopped first; the files of their
 * folders stay. `onDone` gets the ids of the chats deleted.
 */
export function DeleteGroupDialog({
  group,
  chats,
  onClose,
  onDone,
}: {
  group: ConversationGroup;
  chats: readonly ConversationSummary[];
  onClose: () => void;
  onDone: (deleted: string[]) => void;
}) {
  const t = useT();
  const s = t.sidebar;
  const project = Boolean(group.task);
  const [withChats, setWithChats] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const running = chats.filter((c) => c.running).length;

  const remove = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await api.deleteGroup(group.id, withChats && chats.length > 0);
      onDone(withChats ? chats.map((c) => c.id) : []);
    } catch (e) {
      setError(s.deleteGroupFailed((e as Error).message));
      setBusy(false);
    }
  };

  return (
    <DialogShell
      title={project ? s.deleteProjectTitle(group.name) : s.deleteGroupTitle(group.name)}
      onClose={onClose}
      closeDisabled={busy}
      portal
      className="task-dialog delete-group-dialog"
      footer={(close) => (
        <>
          <button type="button" className="ghost" data-autofocus onClick={close} disabled={busy}>
            {t.common.cancel}
          </button>
          <button type="button" className="primary relay-dialog-primary" disabled={busy} onClick={() => void remove()}>
            {busy
              ? s.deleting
              : withChats && chats.length
                ? (project ? s.deleteProjectWithChats : s.deleteGroupWithChats)(chats.length)
                : project
                  ? s.deleteProject
                  : s.deleteGroup}
          </button>
        </>
      )}
    >
      <p className="relay-dialog-intro">{project ? s.deleteProjectBody : s.deleteGroupBody}</p>
      {chats.length > 0 && (
        <div className="checks-flags delete-group-chats">
          <label className="check-row">
            <input type="checkbox" checked={withChats} disabled={busy} onChange={(e) => setWithChats(e.target.checked)} />
            <span>
              {s.deleteChatsToo(chats.length)}
              <span className="small muted checks-flag-hint">{withChats ? s.deleteChatsHint : s.keepChatsHint}</span>
            </span>
          </label>
        </div>
      )}
      {withChats && running > 0 && (
        <p className="task-dialog-risk" role="note">
          {s.deleteChatsRunning(running)}
        </p>
      )}
      {error && (
        <p className="group-error" role="alert">
          {error}
        </p>
      )}
    </DialogShell>
  );
}

export function ProjectFolderField({
  id,
  value,
  onChange,
  lockedCount = 0,
  help,
}: {
  id: string;
  value: string[];
  onChange: (value: string[]) => void;
  lockedCount?: number;
  help?: string;
}) {
  const k = useT().taskGroup;
  const helpId = id + '-help';
  return (
    <div className="task-dialog-field">
      <label className="task-dialog-label" htmlFor={id}>
        {k.rootLabel}
      </label>
      <span className="muted small" id={helpId}>
        {help ?? k.rootHelp}
      </span>
      <CwdInput
        id={id}
        ariaDescribedBy={helpId}
        value={value}
        lockedCount={lockedCount}
        placeholder={k.rootPlaceholder}
        onChange={onChange}
      />
    </div>
  );
}

/** Sets the folder(s) of a project made before projects had folders (its board's "Set the project folder"). */
export function ProjectFolderDialog({ groupId, onClose, onDone }: { groupId: string; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const k = t.taskGroup;
  const [root, setRoot] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (busy || !root[0]) return;
    setBusy(true);
    setError('');
    try {
      await orCreateCwd(
        (create) =>
          api.setTaskGroup(groupId, true, undefined, root[0], create, undefined, undefined, {
            ...(root.length > 1 ? { extraRoots: root.slice(1) } : {}),
          }),
        (missing) => confirm(k.confirmCreateRoot(missing)),
      );
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
      return;
    }
    onDone();
    onClose();
  };
  return (
    <DialogShell
      title={k.setRoot}
      onClose={onClose}
      dirty={root.length > 0}
      closeDisabled={busy}
      portal
      className="task-dialog"
      footer={(close) => (
        <>
          <button type="button" className="ghost" onClick={close} disabled={busy}>
            {t.common.cancel}
          </button>
          <button type="button" className="primary relay-dialog-primary" disabled={busy || !root[0]} onClick={() => void save()}>
            {t.common.save}
          </button>
        </>
      )}
    >
      <ProjectFolderField id="project-root-set" value={root} onChange={setRoot} />
      {error && (
        <p className="group-error" role="alert">
          {error}
        </p>
      )}
    </DialogShell>
  );
}
