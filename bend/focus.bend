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
  # A card that asks the user or hands them something to do (approval, outbox, handover, secrets,
  # command, steps, interactive, ui, schedule).
  SegAsk{}
  # What a reply shows for itself (progress, memory, task, notice, job, canvas).
  SegNote{}

def text_layer(answer: Bool) -> Layer:
  match answer:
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
