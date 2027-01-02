import Base

# Formal model of focus reading (重點閱讀, src/web/focus.ts): the chat read for its results.
# - Which replies fold to their answer's opening (`replyFolds`): never one still written, one the team
#   waits on the user's answer to (`waitsOnUser`: stopped for it, or due once the team has replied to
#   another card's answer), one the lead review flagged, one that failed, or one the user opened.
# - What a folded reply hides (`segmentLayer`, `foldsAway`): only the detail layer (what it said on the
#   way, its tool calls, its to-do list); never its answer, a card that asks the user or one that tells
#   them something.
# - What the digest lists as needing the user (`needsYou`): what decides a turn (approvals, a browser
#   handed over, the outbox) always; the rest (questions, steps, a design, checks, failures, flagged
#   review points) once the team stops.
# - Where the digest's review summary comes from (`roundDigest`): the lead agent's finished review alone,
#   never the member who spoke last; and where its round starts (`startsRound`): never at a message that
#   joined a discussion under way (queued, steered), as the review reads it.
# - When the chat counts as read (`recordsRead`): in front, at the end of the list, and only forward; the end
#   of the list being its bottom, or the digest where the list stopped for the review that is the latest
#   message (`atReadingEnd`), and nowhere else.

type Layer is Data:
  LayerAct{}
  LayerKnow{}
  LayerDetail{}

# A reply's segments, as focus reading sorts them.
type SegKind is Data:
  # Words of the reply (its answer, or what it said on the way).
  SegText{}
  # Its tool calls and thinking.
  SegActivity{}
  # Its to-do list.
  SegTodo{}
  # A card that asks the user or hands them something to do (pending approval, outbox, handover, secrets,
  # command, steps, interactive, ui, schedule).
  SegAsk{}
  # Resolved approvals from one work stretch: notable when any was declined, withdrawn or expired.
  SegApprovals{notable: Bool}
  # What a reply shows for itself (progress, memory, task, notice, job, canvas).
  SegNote{}

def text_layer(answer: Bool) -> Layer:
  match answer:
    case True{}:
      LayerKnow{}
    case False{}:
      LayerDetail{}

def approvals_layer(notable: Bool) -> Layer:
  match notable:
    case True{}:
      LayerKnow{}
    case False{}:
      LayerDetail{}

# Which layer a segment is in: `answer` says it is the reply's answer (`answerIndex`).
def segment_layer(kind: SegKind, answer: Bool) -> Layer:
  match kind:
    case SegText{}:
      text_layer(answer)
    case SegActivity{}:
      LayerDetail{}
    case SegTodo{}:
      LayerDetail{}
    case SegAsk{}:
      LayerAct{}
    case SegApprovals{notable}:
      approvals_layer(notable)
    case SegNote{}:
      LayerKnow{}

# Only the detail layer folds away.
def folds_away(layer: Layer) -> Bool:
  match layer:
    case LayerAct{}:
      False{}
    case LayerKnow{}:
      False{}
    case LayerDetail{}:
      True{}

# Whether the team waits for the user's answer to a reply (`waitsOnUser`): it stopped for it
# (`waiting_answer`), or the answer is still due once the team has replied to another card's answer
# (`answer_later`).
def waits_on_user(waiting_answer: Bool, answer_later: Bool) -> Bool:
  Bool.or(waiting_answer, answer_later)

# Whether a reply folds in focus reading (`replyFolds`).
def replies_fold(
  focus: Bool,
  live: Bool,
  waiting: Bool,
  flagged: Bool,
  failed: Bool,
  opened: Bool,
  more: Bool
) -> Bool:
  Bool.and(focus,
    Bool.and(Bool.not(live),
      Bool.and(Bool.not(waiting),
        Bool.and(Bool.not(flagged),
          Bool.and(Bool.not(failed),
            Bool.and(Bool.not(opened), more))))))

# Whether a segment is hidden: its reply folds, and the segment is in the layer that folds away.
def segment_hidden(folds: Bool, kind: SegKind, answer: Bool) -> Bool:
  Bool.and(folds, folds_away(segment_layer(kind, answer)))

# What the digest lists as needing the user.
type NeedKind is Data:
  # What decides a turn under way: an approval, a browser handed over, a message in the outbox.
  NeedDecision{}
  # What waits once the team stops: a question, steps, a design, checks, a failure, a flagged point.
  NeedAnswer{}

def needs_listed(kind: NeedKind, running: Bool, pending: Bool) -> Bool:
  match kind:
    case NeedDecision{}:
      pending
    case NeedAnswer{}:
      Bool.and(Bool.not(running), pending)

# Whether the digest gives a review summary: only from the lead agent's review of the round, once it is
# finished and says something; the last reply's member never stands in for it.
def digest_has_review_summary(review_ready: Bool, has_summary: Bool) -> Bool:
  Bool.and(review_ready, has_summary)

# A message of the chat, as the round's start sees it (`startsRound`).
type MsgKind is Data:
  # The user's, sent while the team was not replying.
  MsgAsked{}
  # The user's, sent while the team replied: it waited in the queue, or went into running turns (steered).
  MsgJoined{}
  # A member's reply.
  MsgReply{}
  # Harness Relay's own (a design, a review, team checks).
  MsgSystem{}

# Whether a message starts the round the digest reads: only one the user asked while nobody replied.
def starts_round(kind: MsgKind) -> Bool:
  match kind:
    case MsgAsked{}:
      True{}
    case MsgJoined{}:
      False{}
    case MsgReply{}:
      False{}
    case MsgSystem{}:
      False{}

# Whether the chat is now read up to its latest message (`recordsRead`).
def records_read(visible: Bool, at_end: Bool, newer: Bool) -> Bool:
  Bool.and(visible, Bool.and(at_end, newer))

# Whether the list counts as at its end for reading (`atReadingEnd`): at its bottom, or stopped at the digest
# for the review that is the latest finished message (`landed_on_last`) with the digest still where it stops
# (`at_landing`).
def at_reading_end(at_bottom: Bool, landed_on_last: Bool, at_landing: Bool) -> Bool:
  Bool.or(at_bottom, Bool.and(landed_on_last, at_landing))

# Quick-switch search dialog thread classification (`convStatus()` in src/web/util.ts and
# `searchThreadBucket()` / `SEARCH_SECTION_ORDER` in src/web/sidebar.ts):
# Before a query is typed, the search modal auto-lists conversations in three disjoint sections, in display order:
# - In progress (`SecRunning`): running without a pending decision or team confirmation
# - Needs your reply (`SecNeedsReply`): waiting, confirmTeam, or (when idle) asking/blocked/handedBack
# - New replies (`SecUnread`): idle, unseen, finished with done or error
# Idle, seen (or aborted/empty) conversations map to `SecNone`.
type LastReplyState is Data:
  LastNone{}
  LastDone{}
  LastError{}
  LastAborted{}

type SearchSection is Data:
  SecNone{}
  SecNeedsReply{}
  SecUnread{}
  SecRunning{}

def search_thread_section(
  waiting: Bool,
  confirm: Bool,
  running: Bool,
  asking: Bool,
  blocked: Bool,
  handoff: Bool,
  handed_back: Bool,
  unseen: Bool,
  last_reply: LastReplyState
) -> SearchSection:
  match waiting:
    case True{}:
      SecNeedsReply{}
    case False{}:
      match confirm:
        case True{}:
          SecNeedsReply{}
        case False{}:
          match running:
            case True{}:
              SecRunning{}
            case False{}:
              match asking:
                case True{}:
                  SecNeedsReply{}
                case False{}:
                  match blocked:
                    case True{}:
                      SecNeedsReply{}
                    case False{}:
                      match handoff:
                        case True{}:
                          SecNeedsReply{}
                        case False{}:
                          match handed_back:
                            case True{}:
                              SecNeedsReply{}
                            case False{}:
                              match unseen:
                                case False{}:
                                  SecNone{}
                                case True{}:
                                  match last_reply:
                                    case LastDone{}:
                                      SecUnread{}
                                    case LastError{}:
                                      SecUnread{}
                                    case LastNone{}:
                                      SecNone{}
                                    case LastAborted{}:
                                      SecNone{}

# Display rank of each quick-switch section in the search modal (`SEARCH_SECTION_ORDER` in src/web/sidebar.ts):
# 0: In progress (`SecRunning`), 1: Needs your reply (`SecNeedsReply`), 2: New replies (`SecUnread`), 3: omitted (`SecNone`).
def search_section_rank(s: SearchSection) -> Nat:
  match s:
    case SecRunning{}:
      0n
    case SecNeedsReply{}:
      1n
    case SecUnread{}:
      2n
    case SecNone{}:
      3n

# Whether section `a` is displayed strictly before section `b` in the search modal.
def search_section_before(a: SearchSection, b: SearchSection) -> Bool:
  match a:
    case SecRunning{}:
      match b:
        case SecRunning{}:
          False{}
        case SecNeedsReply{}:
          True{}
        case SecUnread{}:
          True{}
        case SecNone{}:
          True{}
    case SecNeedsReply{}:
      match b:
        case SecRunning{}:
          False{}
        case SecNeedsReply{}:
          False{}
        case SecUnread{}:
          True{}
        case SecNone{}:
          True{}
    case SecUnread{}:
      match b:
        case SecRunning{}:
          False{}
        case SecNeedsReply{}:
          False{}
        case SecUnread{}:
          False{}
        case SecNone{}:
          True{}
    case SecNone{}:
      False{}

# Resolved approval grouping and presentation (`src/web/chat.ts`):
# - Live pending approvals stay standalone interactive cards and split activity runs.
# - Resolved approvals (allowed, auto-allowed, lead-approved, declined, withdrawn, expired, or
#   pending on a finished turn) coalesce alongside activity without splitting it.
# - Declined, withdrawn and expired approvals are notable (`LayerKnow`: never hidden in focus reading);
#   routine allowed approvals fold cleanly as `LayerDetail`.
# - Display mode: 0 unique entries -> empty, 1 unique entry -> inline (with ×N if repeated), 2+ -> group.

type ApprovalStatus is Data:
  StatusPending{}
  StatusAllowed{}
  StatusDenied{}
  StatusWithdrawn{}
  StatusExpired{}

type ApprovalOutcome is Data:
  OutPending{}
  OutAllowed{}
  OutAllowedAlways{}
  OutAllowedAuto{}
  OutReviewApproved{}
  OutDenied{}
  OutWithdrawn{}
  OutExpired{}

type ApprovalDisplay is Data:
  DispEmpty{}
  DispInline{}
  DispGroup{}

def effective_approval_status(status: ApprovalStatus, live: Bool) -> ApprovalStatus:
  match status:
    case StatusPending{}:
      match live:
        case True{}:
          StatusPending{}
        case False{}:
          StatusExpired{}
    case StatusAllowed{}:
      StatusAllowed{}
    case StatusDenied{}:
      StatusDenied{}
    case StatusWithdrawn{}:
      StatusWithdrawn{}
    case StatusExpired{}:
      StatusExpired{}

def approval_is_pending(status: ApprovalStatus, live: Bool) -> Bool:
  match status:
    case StatusPending{}:
      live
    case StatusAllowed{}:
      False{}
    case StatusDenied{}:
      False{}
    case StatusWithdrawn{}:
      False{}
    case StatusExpired{}:
      False{}

def approval_splits_activity(status: ApprovalStatus, live: Bool) -> Bool:
  approval_is_pending(status, live)

def allowed_outcome(auto: Bool, review_approved: Bool, always: Bool) -> ApprovalOutcome:
  match auto:
    case True{}:
      OutAllowedAuto{}
    case False{}:
      match review_approved:
        case True{}:
          OutReviewApproved{}
        case False{}:
          match always:
            case True{}:
              OutAllowedAlways{}
            case False{}:
              OutAllowed{}

def approval_outcome(
  status: ApprovalStatus,
  live: Bool,
  auto: Bool,
  review_approved: Bool,
  always: Bool
) -> ApprovalOutcome:
  match status:
    case StatusPending{}:
      match live:
        case True{}:
          OutPending{}
        case False{}:
          OutExpired{}
    case StatusAllowed{}:
      allowed_outcome(auto, review_approved, always)
    case StatusDenied{}:
      OutDenied{}
    case StatusWithdrawn{}:
      OutWithdrawn{}
    case StatusExpired{}:
      OutExpired{}

def approval_outcome_notable(outcome: ApprovalOutcome) -> Bool:
  match outcome:
    case OutPending{}:
      False{}
    case OutAllowed{}:
      False{}
    case OutAllowedAlways{}:
      False{}
    case OutAllowedAuto{}:
      False{}
    case OutReviewApproved{}:
      False{}
    case OutDenied{}:
      True{}
    case OutWithdrawn{}:
      True{}
    case OutExpired{}:
      True{}

def approval_display_mode(unique: Nat) -> ApprovalDisplay:
  match unique:
    case 0n:
      DispEmpty{}
    case 1n+rest:
      match rest:
        case 0n:
          DispInline{}
        case 1n+_:
          DispGroup{}

# Accessible technical communication model (src/shared/communication.ts):
# - Effective technical explanation depth precedence (`resolveTechDepth`):
#   conversation override > project default > global setting.
# - One-click "Let the team decide" delegation (`delegateUiAllowed`, `delegateAskAllowed`):
#   never fires unattended, while running, disconnected, not waiting, in raw plain-text view,
#   or on restricted cards (approvals, secrets, outbox, steps).
# - One-click plain-language explain via private side follow-up (`explainSideActionAllowed`):
#   enforces the same read-only, non-deleted, non-passed, member-present isolation boundary.
# - Project plan technical defaults (`planTechDefaultsBlocking`):
#   informational and skippable, never blocking plan launch.

type TechDepth is Data:
  DepthPlain{}
  DepthBalanced{}
  DepthTechnical{}

type OptTechDepth is Data:
  DepthNone{}
  DepthSome{val: TechDepth}

def resolve_tech_depth(conv: OptTechDepth, proj: OptTechDepth, global: TechDepth) -> TechDepth:
  match conv:
    case DepthSome{val}:
      val
    case DepthNone{}:
      match proj:
        case DepthSome{val}:
          val
        case DepthNone{}:
          global

def delegate_ui_allowed(
  waiting: Bool,
  plain_mode: Bool,
  running: Bool,
  connected: Bool,
  unattended: Bool,
  restricted: Bool
) -> Bool:
  Bool.and(waiting,
    Bool.and(Bool.not(plain_mode),
      Bool.and(Bool.not(running),
        Bool.and(connected,
          Bool.and(Bool.not(unattended), Bool.not(restricted))))))

def delegate_ask_allowed(
  waiting: Bool,
  running: Bool,
  connected: Bool,
  unattended: Bool,
  restricted: Bool
) -> Bool:
  Bool.and(waiting,
    Bool.and(Bool.not(running),
      Bool.and(connected,
        Bool.and(Bool.not(unattended), Bool.not(restricted)))))

def explain_side_action_allowed(
  reply_exists: Bool,
  is_agent: Bool,
  is_done: Bool,
  is_passed: Bool,
  has_text: Bool,
  after_cutoff: Bool,
  member_present: Bool,
  thread_busy: Bool,
  conv_deleted: Bool,
  budget_exceeded: Bool
) -> Bool:
  Bool.and(reply_exists,
    Bool.and(is_agent,
      Bool.and(is_done,
        Bool.and(Bool.not(is_passed),
          Bool.and(has_text,
            Bool.and(after_cutoff,
              Bool.and(member_present,
                Bool.and(Bool.not(thread_busy),
                  Bool.and(Bool.not(conv_deleted), Bool.not(budget_exceeded))))))))))

def plan_tech_defaults_blocking(has_tech_defaults: Bool, has_open_questions: Bool) -> Bool:
  False{}

# Shared-page focus folding (`sharedReplyFolds`, `sharedReplyClipped`, `sharedSegmentHidden` in
# src/web/focus.ts; `shareFocusFolds` and `SHARE_CSS` in src/web/share.ts):
# - Every eligible member reply on a shared page starts folded to its key points by default,
#   independent of the sharer's transient opened state, and reveals full details via a zero-JS
#   native `<details class="share-focus-fold">` toggle.
# - Never folds non-agent messages, passed replies, streaming replies, replies waiting on the user,
#   replies flagged by a lead review in the shared range, failed replies, or replies with nothing
#   surviving `SHARE_DROP` (no visible detail segment and no lead-cut answer).
# - Zero-JS CSS clipping holds only when `:has()` is supported, `<details>` is closed, and no
#   descendant review quote mark is `:target`; and even then ONLY hides the detail layer (never the
#   answer, waiting decision cards, steps, UI cards, or notes).

def shared_reply_folds(
  is_agent: Bool,
  passed: Bool,
  live: Bool,
  waiting: Bool,
  flagged: Bool,
  failed: Bool,
  has_visible_detail: Bool,
  has_lead_cut: Bool
) -> Bool:
  Bool.and(is_agent,
    Bool.and(Bool.not(passed),
      Bool.and(Bool.not(live),
        Bool.and(Bool.not(waiting),
          Bool.and(Bool.not(flagged),
            Bool.and(Bool.not(failed),
              Bool.or(has_visible_detail, has_lead_cut)))))))

def shared_reply_clipped(
  folds: Bool,
  has_support: Bool,
  details_open: Bool,
  quote_targeted: Bool
) -> Bool:
  Bool.and(folds,
    Bool.and(has_support,
      Bool.and(Bool.not(details_open), Bool.not(quote_targeted))))

def shared_segment_hidden(
  folds: Bool,
  has_support: Bool,
  details_open: Bool,
  quote_targeted: Bool,
  kind: SegKind,
  answer: Bool
) -> Bool:
  Bool.and(shared_reply_clipped(folds, has_support, details_open, quote_targeted),
    folds_away(segment_layer(kind, answer)))

# Shared-page round digest (`sharedDigestShown`, `sharedDigestPartShown`, `sharedDigestBeforeReview`
# in src/web/focus.ts; `shareFocusDigest` in src/web/share.ts):
# - A shared page includes "This round at a glance" (`.focus-digest`) if and only if the last round
#   in the shared range has a ready lead review summary, a skipped/failed review note, or two or more
#   member lines (`member_lines >= 2`).
# - Never emits app-only hints, prompts, or controls on shared pages: no "Needs you" (`PartNeeds`),
#   no "No lead member's review / tick Team settings" hint (`PartNoReviewHint`), and no top-right
#   "Listen" / "Spoken briefing" audio actions (`PartAudioActions`).
# - A ready review summary suppresses any skipped/failed review note.
# - Placed immediately above the trailing lead review card when the shared range ends with one,
#   otherwise at the end of the message list.

type SharedDigestPart is Data:
  PartReviewSummary{}
  PartReviewNote{}
  PartMemberLines{}
  PartNeeds{}
  PartNoReviewHint{}
  PartAudioActions{}

def shared_digest_has_members(member_lines: Nat) -> Bool:
  match member_lines:
    case 0n:
      False{}
    case 1n+rest:
      match rest:
        case 0n:
          False{}
        case 1n+_:
          True{}

def shared_digest_shown(has_review: Bool, has_review_note: Bool, member_lines: Nat) -> Bool:
  Bool.or(has_review, Bool.or(has_review_note, shared_digest_has_members(member_lines)))

def shared_digest_part_shown(
  part: SharedDigestPart,
  has_review: Bool,
  has_review_note: Bool,
  member_lines: Nat
) -> Bool:
  match part:
    case PartReviewSummary{}:
      has_review
    case PartReviewNote{}:
      Bool.and(Bool.not(has_review), has_review_note)
    case PartMemberLines{}:
      shared_digest_has_members(member_lines)
    case PartNeeds{}:
      False{}
    case PartNoReviewHint{}:
      False{}
    case PartAudioActions{}:
      False{}

def shared_digest_before_review(shown: Bool, ends_with_review: Bool) -> Bool:
  Bool.and(shown, ends_with_review)

