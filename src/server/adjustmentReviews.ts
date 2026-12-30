import { randomUUID } from 'node:crypto';
import { adjustmentSnippet } from '../shared/notify';
import { crossProjectRequestAutoApplies } from '../shared/crossProject';
import type { Conversation, CrossProjectRelay, Lang, Permission, PlannedThread, ProjectAdjustment } from '../shared/types';
import { buildCrossProjectRequestPrompt } from './crossProject';
import { HttpError } from './errors';
import { currentLang, t, withLang } from './i18n';
import type { LeadDrafts } from './leadDrafts';
import {
  ADJUSTMENT_COOLDOWN,
  adjustmentEditable,
  adjustmentReviewTimeoutMs,
  adjustmentTarget,
  canAutoApplyAdjustmentItem,
  editAdjustmentItem,
  persistedAdjustmentRequest,
  shouldAutoApplyAdjustments,
  shouldTriggerQuiescenceReview,
  type AdjustmentBoard,
  type AdjustmentItemEdit,
} from './projectAdjustments';
import type { Store, StoredAdjustmentPlan } from './store';

/** A newly proposed batch of project task adjustments, for push notifications. */
export interface ProposedProjectAdjustments {
  groupId: string;
  name: string;
  version: string;
  items: ProjectAdjustment[];
}

const QUIESCENCE_REVIEW_REQUEST =
  'All execution tasks in this project are now idle with no pending user decisions, while a stall signal remains (a blocked card, an unanswered expect-reply wait, or cross-task messaging with an in-progress card). Check whether any task stalled or forgot a handoff, and propose concrete adjustments (such as messaging a task to continue, clarifying a purpose, or adding a missing step) only if warranted.';

const BRIEF_UPDATE_REVIEW_REQUEST =
  'The user updated the project goal and requirements brief from the clarification chat. Compare current tasks with the updated goal and brief.';

interface ProjectChats {
  unavailable(groupId: string): HttpError | undefined;
  /** True while requirements clarification awaits the user's answer to the lead member before planning/adjusting tasks. */
  clarificationPending?(groupId: string): boolean;
  create(groupId: string, threads: PlannedThread[]): Conversation[];
  open(groupId: string, id: string, message: string): Promise<void>;
  /** Wakes an existing task after a user-approved `kind: 'message'` adjustment was posted to it. */
  wake?(convId: string): void;
  /** Dispatches a cross-project `kind: 'relay'` adjustment item once approved (or auto-applied for read-only intents). */
  dispatchRelay?(
    groupId: string,
    item: Extract<ProjectAdjustment, { kind: 'relay' }>,
    origin: 'user' | 'lead',
    opts?: { approvedByUser?: boolean; threadId?: string },
  ): void;
  /** Called once a review finishes with at least one suggested adjustment. */
  proposed?(proposal: ProposedProjectAdjustments): void;
  /** Current maximum dependencies per task (`projectMaxDependsOn`). */
  maxDepends?(): number;
  /** Current turn timeout in milliseconds (`turnTimeoutMinutes * 60_000`). */
  timeoutMs?(): number;
  /** Effective permission ceiling for a project's autonomously applied adjustment messages. */
  projectPermission?(groupId: string): Permission;
}

/**
 * Planning never changes the board's work directly. User-approved `apply()` applies an explicit, versioned selection;
 * when a project runs with `review: 'auto'`, automatic non-initial reviews auto-apply eligible task adjustments
 * (`canAutoApplyAdjustmentItem()`) through `reserveAutoAdjustments()` while keeping goal, brief, and user-owned
 * purpose suggestions proposed for explicit user confirmation.
 */
export class AdjustmentReviews {
  private planning = new Map<string, AbortController>();
  private reviews = new Set<Promise<void>>();
  private opening = new Map<string, Promise<string[]>>();
  private crossProjectCallbacks = new Map<
    string,
    {
      version: string;
      onDone: (outcome: { status: 'proposed' | 'delivered' | 'failed'; version?: string; error?: string }) => void;
    }
  >();

  private settleCrossProjectCallback(
    id: string,
    outcome: { status: 'proposed' | 'delivered' | 'failed'; version?: string; error?: string },
    onlyVersion?: string,
  ): void {
    const entry = this.crossProjectCallbacks.get(id);
    if (!entry) return;
    if (onlyVersion && entry.version !== onlyVersion) return;
    this.crossProjectCallbacks.delete(id);
    entry.onDone(outcome);
  }

  constructor(
    private store: Store,
    private drafts: LeadDrafts,
    private chats: ProjectChats,
  ) {}

  active(id: string): boolean {
    return this.opening.has(id);
  }

  async settled(): Promise<void> {
    await Promise.allSettled([...this.reviews, ...this.opening.values()]);
  }

  /** Triggered only by a member posting a project message or reporting a card change. */
  activity(id: string): void {
    if (this.chats.clarificationPending?.(id)) return;
    if (this.store.adjustmentReviewedAt(id) + ADJUSTMENT_COOLDOWN > Date.now() || this.store.taskPlan(id)) return;
    const current = this.store.storedAdjustments(id);
    if (current && !current.launch?.complete && (current.state === 'planning' || current.launch || current.items?.length)) return;
    this.startReview(id, '', true);
  }

  /**
   * Triggered when every execution task of an active project has gone idle while a concrete stall/coordination signal
   * remains (`quiescenceHasSignal()`: a blocked card, an open `expect-reply` wait, or cross-thread messaging with a
   * `doing` card) and no user decision/hand-back/stop or pending wake is already queued.
   */
  quiescent(
    id: string,
    check: {
      hasExecutionThreads: boolean;
      allIdle: boolean;
      hasStallSignal: boolean;
      hasUserDecision: boolean;
      hasPendingWake: boolean;
    },
    now = Date.now(),
  ): boolean {
    if (this.chats.unavailable(id) || !this.store.adjustmentBoard(id)) return false;
    const current = this.store.storedAdjustments(id);
    const busyOrProposed =
      this.active(id) ||
      Boolean(this.store.taskPlan(id)) ||
      Boolean(current && !current.launch?.complete && (current.state === 'planning' || current.launch || current.items?.length));
    const cooldownElapsed = this.store.adjustmentReviewedAt(id) + ADJUSTMENT_COOLDOWN <= now;
    if (!shouldTriggerQuiescenceReview({ ...check, cooldownElapsed, busyOrProposed })) return false;
    try {
      this.startReview(id, QUIESCENCE_REVIEW_REQUEST, true);
      return true;
    } catch {
      return false;
    }
  }

  /** The goal write and its pending flag committed together. Open an outstanding accepted batch first. */
  changedGoal(id: string): void {
    if (!this.store.goalReviewPending(id) || this.active(id) || this.chats.unavailable(id)) return;
    if (!this.store.taskThreads(id).some((th) => th.role !== 'discovery')) return;
    const current = this.store.storedAdjustments(id);
    const initial = this.store.storedTaskPlan(id);
    if ((current?.launch && !current.launch.complete) || (initial?.launch && !initial.launch.complete)) return;
    this.startReview(id, 'The user just edited the project goal. Compare current work with the updated goal.', true);
  }

  private ensureAvailable(id: string): void {
    const refused = this.chats.unavailable(id);
    if (refused) throw refused;
  }

  request(id: string, request: string, version: string | null, initial = false, opts?: { briefUpdated?: boolean }): void {
    const current = this.store.storedAdjustments(id);
    const visible = current && !current.launch?.complete ? current.version : null;
    if (version !== visible) throw new HttpError(409, t().projectAdjustmentPlanChanged, 'adjustment-plan-changed');
    if (current && !current.launch?.complete && (current.state === 'planning' || current.state === 'applying')) {
      throw new HttpError(409, t().projectPlanStarting);
    }
    // Retrying a failed initial group-to-project review keeps its initial planning & adjustment prompt.
    const keepInitial = initial || Boolean(current?.state === 'failed' && current.initial);
    const promptRequest = opts?.briefUpdated && !request.trim() ? BRIEF_UPDATE_REVIEW_REQUEST : request;
    this.startReview(id, promptRequest, false, keepInitial, request);
  }

  /**
   * Triggered by an incoming cross-project `request` relay from a linked project: runs a read-only adjustment
   * review on the target project with `forceProposed: true` so resulting proposals NEVER auto-apply even when
   * the target project runs in `auto` task-review mode (`crossProjectRequestAutoApplies() === false`).
   */
  requestCrossProject(
    id: string,
    relay: CrossProjectRelay,
    onDone?: (outcome: { status: 'proposed' | 'delivered' | 'failed'; version?: string; error?: string }) => void,
  ): boolean {
    const unavailable = this.chats.unavailable(id);
    if (unavailable) {
      onDone?.({ status: 'failed', error: unavailable.message });
      return false;
    }
    if (this.chats.clarificationPending?.(id)) {
      onDone?.({ status: 'failed', error: t().projectClarificationNeedsAnswer });
      return false;
    }
    const current = this.store.storedAdjustments(id);
    if (this.active(id) || (current?.launch && !current.launch.complete)) {
      onDone?.({ status: 'failed', error: t().projectPlanStarting });
      return false;
    }
    if (current && !current.launch?.complete && current.state === 'proposed' && (current.items?.length ?? 0) > 0) {
      onDone?.({ status: 'failed', error: t().projectRelayTargetPending });
      return false;
    }
    try {
      this.startReview(id, buildCrossProjectRequestPrompt(relay), true, false, '', {
        forceProposed: true,
        crossProjectRelayId: relay.id,
        crossProjectThreadId: relay.threadId,
        onCrossProjectDone: onDone,
      });
      return true;
    } catch (err) {
      onDone?.({ status: 'failed', error: (err as Error).message });
      return false;
    }
  }
  /** Resumes an interrupted read-only adjustment review after a server restart (`Orchestrator.resumeInterrupted()`). */
  resumeReview(id: string, existing: StoredAdjustmentPlan, nextResumes: number): void {
    const req = existing.promptRequest ?? existing.request ?? '';
    const auto = Boolean(existing.automatic);
    const initial = Boolean(existing.initial);
    this.startReview(id, req, auto, initial, existing.request ?? req, {
      version: existing.version,
      resumes: nextResumes,
      lang: existing.lang,
      forceProposed: Boolean(existing.forceProposed),
      ...(existing.crossProjectRelayId ? { crossProjectRelayId: existing.crossProjectRelayId } : {}),
      ...(existing.crossProjectThreadId ? { crossProjectThreadId: existing.crossProjectThreadId } : {}),
    });
  }

  private notifyProposed(id: string, name: string, version: string, items: ProjectAdjustment[]): void {
    this.store.readNotifications({ groupId: id });
    if (!items.length) return;
    const kept = this.store.addNotification({
      id: randomUUID(),
      groupId: id,
      kind: 'adjustments',
      text: adjustmentSnippet(items),
      createdAt: Date.now(),
    });
    if (kept) this.chats.proposed?.({ groupId: id, name, version, items });
  }

  private partitionAutoItems(
    board: Pick<AdjustmentBoard, 'threads'>,
    items: readonly ProjectAdjustment[],
  ): { autoItems: ProjectAdjustment[]; manualItems: ProjectAdjustment[] } {
    const purposeByOf = new Map(board.threads.map((th) => [th.id, th.purposeBy]));
    const autoItems: ProjectAdjustment[] = [];
    const manualItems: ProjectAdjustment[] = [];
    for (const item of items) {
      const purposeByUser = item.kind === 'purpose' && purposeByOf.get(item.threadId) === 'user';
      const relayIntent = item.kind === 'relay' ? item.intent : undefined;
      if (canAutoApplyAdjustmentItem(item.kind, purposeByUser, relayIntent)) autoItems.push(item);
      else manualItems.push(item);
    }
    return { autoItems, manualItems };
  }

  private completeOrPromoteRemaining(id: string, groupName: string, plan: StoredAdjustmentPlan): void {
    // Commit completion receipt first so `last_acceptance` stays idempotent even when promoting remaining manual items.
    this.store.setAdjustments(id, { ...plan, launch: { ...plan.launch!, complete: true } });
    const remaining = plan.remaining;
    if (!remaining?.items.length) return;
    const next: StoredAdjustmentPlan = {
      version: randomUUID(),
      state: 'proposed',
      at: Date.now(),
      automatic: true,
      ...(plan.lang ? { lang: plan.lang } : {}),
      items: remaining.items,
      targets: remaining.targets,
    };
    this.store.setAdjustments(id, next);
    // Avoid emitting a transient push notification if a pending goal edit is about to supersede this plan in `finally`.
    if (!this.store.goalReviewPending(id)) this.notifyProposed(id, groupName, next.version, remaining.items);
  }

  private autoApply(id: string, groupName: string, proposed: StoredAdjustmentPlan, autoItems: ProjectAdjustment[]): Promise<string[]> {
    const ids = autoItems.map((item) => item.id);
    const additions = autoItems.filter((item) => item.kind === 'add');
    const messages = autoItems.filter((item): item is Extract<ProjectAdjustment, { kind: 'message' }> => item.kind === 'message');
    const relays = autoItems.filter((item): item is Extract<ProjectAdjustment, { kind: 'relay' }> => item.kind === 'relay');
    const leadPerm = this.chats.projectPermission?.(id) ?? 'read-only';
    const plan = this.store.reserveAutoAdjustments(
      id,
      proposed.version,
      ids,
      additions.length ? this.chats.create(id, additions) : [],
      this.chats.maxDepends?.(),
      leadPerm,
    );
    for (const item of messages) this.chats.wake?.(item.threadId);
    for (const item of relays) {
      this.chats.dispatchRelay?.(id, item, 'lead', {
        ...(proposed.crossProjectThreadId ? { threadId: proposed.crossProjectThreadId } : {}),
      });
    }
    this.store.readNotifications({ groupId: id });
    const launch = plan.launch!;
    const work = Promise.resolve().then(async () => {
      try {
        for (const [index, chat] of launch.ids.entries()) {
          await this.chats.open(id, chat, additions[index]!.message);
        }
        const liveName = this.store.getGroup(id)?.name ?? groupName;
        this.completeOrPromoteRemaining(id, liveName, plan);
        return launch.ids;
      } catch (err) {
        this.store.setAdjustments(id, { ...plan, state: 'proposed', error: (err as Error).message });
        throw err;
      } finally {
        this.opening.delete(id);
        this.changedGoal(id);
      }
    });
    this.opening.set(id, work);
    return work;
  }

  /**
   * Called when a project switches task review from `manual` to `auto`: if an automatic non-initial adjustment
   * proposal is currently waiting for confirmation, auto-applies its eligible task adjustments immediately
   * (keeping any goal/brief/user-owned-purpose suggestions proposed for confirmation).
   */
  autoApplyPending(id: string): void {
    if (this.chats.unavailable(id) || this.chats.clarificationPending?.(id) || this.active(id)) return;
    const group = this.store.getGroup(id);
    if (!group?.task) return;
    const current = this.store.storedAdjustments(id);
    if (!current || current.state !== 'proposed' || current.launch || !current.items?.length) return;
    if (current.forceProposed && !crossProjectRequestAutoApplies(group.task.review ?? 'auto')) return;
    if (!shouldAutoApplyAdjustments(group.task.review, Boolean(current.automatic), Boolean(current.initial))) return;
    const board = this.store.adjustmentBoard(id);
    if (!board) return;
    const { autoItems } = this.partitionAutoItems(board, current.items);
    if (!autoItems.length) return;
    const lang: Lang = current.lang === 'en' ? 'en' : current.lang === 'zh-TW' ? 'zh-TW' : currentLang();
    withLang(lang, () => {
      try {
        const work = this.autoApply(id, group.name, current, autoItems);
        const run = work
          .then(
            () => undefined,
            () => undefined,
          )
          .finally(() => {
            this.reviews.delete(run);
          });
        this.reviews.add(run);
      } catch {
        // Target changed concurrently before reservation: keep the proposal proposed for user review.
      }
    });
  }

  private startReview(
    id: string,
    request: string,
    automatic: boolean,
    initial = false,
    userRequest = request,
    resumeOpts?: {
      version?: string;
      resumes?: number;
      lang?: Lang;
      forceProposed?: boolean;
      crossProjectRelayId?: string;
      crossProjectThreadId?: string;
      onCrossProjectDone?: (outcome: { status: 'proposed' | 'delivered' | 'failed'; version?: string; error?: string }) => void;
    },
  ): void {
    this.ensureAvailable(id);
    if (this.chats.clarificationPending?.(id)) throw new HttpError(409, t().projectClarificationNeedsAnswer);
    const board = this.store.adjustmentBoard(id);
    if (!board) throw new HttpError(404, t().groupNotFound);
    const current = this.store.storedAdjustments(id);
    if (this.active(id) || (current?.launch && !current.launch.complete)) throw new HttpError(409, t().projectPlanStarting);
    this.settleCrossProjectCallback(id, { status: 'failed', error: t().projectRelayCancelled });
    this.planning.get(id)?.abort();
    const controller = new AbortController();
    this.planning.set(id, controller);
    const savedRequest = persistedAdjustmentRequest(automatic, userRequest);
    const lang = resumeOpts?.lang ?? currentLang();
    const plan: StoredAdjustmentPlan = {
      version: resumeOpts?.version ?? randomUUID(),
      state: 'planning',
      at: Date.now(),
      ...(savedRequest ? { request: savedRequest } : {}),
      ...(initial ? { initial: true } : {}),
      ...(request ? { promptRequest: request } : {}),
      ...(automatic ? { automatic: true } : {}),
      ...(resumeOpts?.forceProposed ? { forceProposed: true } : {}),
      ...(resumeOpts?.crossProjectRelayId ? { crossProjectRelayId: resumeOpts.crossProjectRelayId } : {}),
      ...(resumeOpts?.crossProjectThreadId ? { crossProjectThreadId: resumeOpts.crossProjectThreadId } : {}),
      resumes: resumeOpts?.resumes ?? 0,
      lang,
    };
    if (resumeOpts?.onCrossProjectDone) {
      this.crossProjectCallbacks.set(id, { version: plan.version, onDone: resumeOpts.onCrossProjectDone });
    }
    this.store.setAdjustments(id, plan, true);
    this.store.readNotifications({ groupId: id });
    const mine = () => this.planning.get(id) === controller && this.store.storedAdjustments(id)?.version === plan.version;
    const timer = setTimeout(() => {
      if (mine()) {
        const errMsg = withLang(lang, () => t().projectAdjustmentTimeout);
        this.store.setAdjustments(id, { ...plan, state: 'failed', error: errMsg });
        this.planning.delete(id);
        this.settleCrossProjectCallback(id, { status: 'failed', error: errMsg }, plan.version);
      }
      controller.abort();
    }, adjustmentReviewTimeoutMs(this.chats.timeoutMs?.()));
    timer.unref();
    const review = withLang(lang, () =>
      this.drafts
        .adjustments(board, request, controller.signal, initial)
        .then((items) => {
          if (!mine()) {
            this.settleCrossProjectCallback(id, { status: 'failed', error: t().projectRelayCancelled }, plan.version);
            return;
          }
          // Review completed: disarm the review timeout and release the planning slot before opening any added chats
          // so a slow `autoApply()` opening can never be overwritten as a review timeout.
          clearTimeout(timer);
          if (this.planning.get(id) === controller) this.planning.delete(id);
          const group = this.store.getGroup(id);
          if (!group?.task) {
            this.settleCrossProjectCallback(id, { status: 'failed', error: t().groupNotFound }, plan.version);
            return;
          }
          const targets = Object.fromEntries(items.map((item) => [item.id, adjustmentTarget(board, item)]));
          const proposed: StoredAdjustmentPlan = { ...plan, state: 'proposed', items, targets };
          this.store.setAdjustments(id, automatic && !items.length ? null : proposed);
          if (!items.length) {
            this.store.readNotifications({ groupId: id });
            this.settleCrossProjectCallback(id, { status: 'delivered' }, plan.version);
            return;
          }
          const allowAuto =
            (!resumeOpts?.forceProposed || crossProjectRequestAutoApplies(group.task.review ?? 'auto')) &&
            shouldAutoApplyAdjustments(group.task.review, automatic, initial);
          if (allowAuto) {
            const liveBoard = this.store.adjustmentBoard(id) ?? board;
            const { autoItems } = this.partitionAutoItems(liveBoard, items);
            if (autoItems.length) {
              try {
                return this.autoApply(id, group.name, proposed, autoItems).then(
                  () => undefined,
                  () => undefined,
                );
              } catch {
                // Target changed concurrently before reservation: fall back to keeping the proposal for user review.
              }
            }
          }
          this.notifyProposed(id, group.name, plan.version, items);
          this.settleCrossProjectCallback(id, { status: 'proposed', version: plan.version }, plan.version);
        })
        .catch((err: Error) => {
          if (mine() && !controller.signal.aborted) {
            this.store.setAdjustments(id, { ...plan, state: 'failed', error: err.message });
            this.settleCrossProjectCallback(id, { status: 'failed', error: err.message }, plan.version);
          } else {
            this.settleCrossProjectCallback(id, { status: 'failed', error: t().projectRelayCancelled }, plan.version);
          }
        })
        .finally(() => {
          clearTimeout(timer);
          this.reviews.delete(review);
          if (this.planning.get(id) === controller) this.planning.delete(id);
        }),
    );
    this.reviews.add(review);
  }

  stopAll(): void {
    for (const c of this.planning.values()) c.abort();
    this.planning.clear();
    this.crossProjectCallbacks.clear();
  }

  cancel(id: string): void {
    this.planning.get(id)?.abort();
    this.planning.delete(id);
    this.settleCrossProjectCallback(id, { status: 'failed', error: t().projectRelayCancelled });
  }

  dismiss(id: string, version: string): void {
    this.ensureAvailable(id);
    const current = this.store.storedAdjustments(id);
    if (!current || current.version !== version || current.launch) throw new HttpError(409, t().projectPlanChanged);
    this.cancel(id);
    this.store.setAdjustments(id, null);
    this.store.readNotifications({ groupId: id });
  }

  /**
   * Edits one proposed adjustment (`add`, `purpose`, `message`, `goal`, or `brief`) by hand on the exact `version`
   * the user saw, before any selection is reserved (`adjustmentEditable()`) and only while that item's target still
   * matches the reviewed snapshot (`adjustmentTarget()`). Rotates `version` (keeping `at` and item IDs) so stale
   * tabs cannot apply or overwrite it.
   */
  edit(id: string, version: string, itemId: string, edit: AdjustmentItemEdit): void {
    this.ensureAvailable(id);
    if (this.active(id)) throw new HttpError(409, t().projectPlanStarting);
    const board = this.store.adjustmentBoard(id);
    if (!board) throw new HttpError(404, t().groupNotFound);
    const current = this.store.storedAdjustments(id);
    if (!current || !adjustmentEditable(current, version)) {
      throw new HttpError(409, t().projectAdjustmentPlanChanged, 'adjustment-plan-changed');
    }
    const old = current.items?.find((item) => item.id === itemId);
    if (!old || old.kind === 'reopen') throw new HttpError(400, t().invalidField('itemId'));
    if (adjustmentTarget(board, old) !== current.targets?.[old.id]) {
      throw new HttpError(409, t().projectAdjustmentTargetChanged(old.title), 'adjustment-target-changed');
    }
    const result = editAdjustmentItem(current.items ?? [], itemId, edit, board, this.chats.maxDepends?.());
    if (typeof result === 'string') {
      const title = (edit.title ?? '').replace(/\s+/g, ' ').trim();
      if (result === 'titleInPlan') throw new HttpError(409, t().projectAdjustmentTitleInPlan(title));
      if (result === 'titleInProject') throw new HttpError(409, t().projectAdjustmentTitleTaken(title));
      throw new HttpError(400, t().invalidField(result === 'kind' ? 'itemId' : result));
    }
    if (!Array.isArray(result)) throw new HttpError(400, t().projectAdjustmentMentionTooLong(result.tooLong));
    const updated = result.find((item) => item.id === old.id)!;
    const targets = old.kind === 'add' ? { ...current.targets!, [old.id]: adjustmentTarget(board, updated) } : current.targets;
    this.store.setAdjustments(id, { ...current, items: result, targets, version: randomUUID(), error: undefined });
  }

  async apply(id: string, version: string, ids: string[]): Promise<string[]> {
    this.ensureAvailable(id);
    const changed = () => new HttpError(409, t().projectPlanChanged);
    const current = this.store.storedAdjustments(id);
    if (!current?.launch && this.chats.clarificationPending?.(id)) {
      throw new HttpError(409, t().projectClarificationNeedsAnswer);
    }
    if (!ids.length || new Set(ids).size !== ids.length) throw changed();
    if (!current || current.version !== version) {
      const accepted = this.store.acceptedAdjustments(id);
      if (accepted?.version === version && accepted.selected.length === ids.length && ids.every((i) => accepted.selected.includes(i)))
        return accepted.ids;
      throw changed();
    }
    const selected = current.items?.filter((item) => ids.includes(item.id));
    if (!selected || selected.length !== ids.length) throw changed();
    if (current.launch) {
      if (ids.length !== current.launch.selected.length || ids.some((i) => !current.launch!.selected.includes(i))) throw changed();
      if (current.launch.complete) return current.launch.ids;
      const running = this.opening.get(id);
      if (running) return running;
    }
    const additions = selected.filter((item) => item.kind === 'add');
    const messages = selected.filter((item): item is Extract<ProjectAdjustment, { kind: 'message' }> => item.kind === 'message');
    const relays = selected.filter((item): item is Extract<ProjectAdjustment, { kind: 'relay' }> => item.kind === 'relay');
    const freshReserve = !current.launch;
    const plan = current.launch
      ? { ...current, state: 'applying' as const, error: undefined }
      : this.store.reserveAdjustments(
          id,
          version,
          ids,
          additions.length ? this.chats.create(id, additions) : [],
          this.chats.maxDepends?.(),
        );
    if (current.launch) this.store.setAdjustments(id, plan);
    if (freshReserve) {
      for (const item of messages) this.chats.wake?.(item.threadId);
      for (const item of relays) {
        this.chats.dispatchRelay?.(id, item, 'lead', {
          approvedByUser: true,
          ...(current.crossProjectThreadId ? { threadId: current.crossProjectThreadId } : {}),
        });
      }
    }
    this.store.readNotifications({ groupId: id });
    const launch = plan.launch!;
    const work = Promise.resolve().then(async () => {
      try {
        for (const [index, chat] of launch.ids.entries()) {
          await this.chats.open(id, chat, additions[index]!.message);
        }
        const liveName = this.store.getGroup(id)?.name ?? '';
        this.completeOrPromoteRemaining(id, liveName, plan);
        return launch.ids;
      } catch (err) {
        this.store.setAdjustments(id, { ...plan, state: 'proposed', error: (err as Error).message });
        throw err;
      } finally {
        this.opening.delete(id);
        this.changedGoal(id);
      }
    });
    this.opening.set(id, work);
    return work;
  }
}
