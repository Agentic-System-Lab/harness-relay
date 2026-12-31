import Base

# Formal model of Harness Relay's lightweight on-demand requirements clarification during Auto Team
# design (`src/shared/designClarify.ts`), active project task user notifications, and on-demand
# `relay_guide` topic coverage (`src/server/prompt.ts`).
#
# Invariants proved in LAWS.bend / PROOF.bend:
# 1. Lead-member team-design clarification (`choice: "clarify"`) is NEVER allowed for scheduled runs,
#    unattended runs, explicit user skip (`no_clarify`), or once `MAX_DESIGN_CLARIFY_ROUNDS` (2)
#    consecutive clarification rounds have occurred; it IS allowed for interactive runs below cap.
# 2. Answering a conversation pause re-enters Auto Team design iff `pause.clarifyDesign` is true.
# 3. Skipping a lead-design clarification (`POST /api/conversations/:id/clarify/skip`) is allowed
#    iff the conversation is idle and currently paused on a lead-design clarification.
# 4. Clarifying questions pause the conversation (`asking == True`, `running == False`), producing
#    an urgent `answer` need (notifying the user and appearing in Needs attention).
# 5. A project task's `<task-message to="user">` triggers inbox + push notification iff it was sent
#    and addressed to the user.
# 6. Every supported `relay_guide` topic (`Handoffs`, `Preview`, `Schedule`, `GenerativeUi`) is known
#    and returns a full on-demand guide; unknown topics are rejected.

type ClarifyRounds is Data:
  Rounds0{}
  Rounds1{}
  Rounds2Plus{}

def rounds_below_cap(r: ClarifyRounds) -> Bool:
  match r:
    case Rounds0{}:
      True{}
    case Rounds1{}:
      True{}
    case Rounds2Plus{}:
      False{}

def design_clarify_allowed(
  is_schedule: Bool,
  unattended: Bool,
  no_clarify: Bool,
  prior_rounds: ClarifyRounds
) -> Bool:
  match is_schedule unattended no_clarify:
    case False{} False{} False{}:
      rounds_below_cap(prior_rounds)
    case _ _ _:
      False{}

def resumes_with_auto_team(is_clarify_design: Bool) -> Bool:
  is_clarify_design

def skip_clarify_allowed(has_clarify_pause: Bool, busy: Bool) -> Bool:
  match has_clarify_pause busy:
    case True{} False{}:
      True{}
    case _ _:
      False{}

def clarify_triggers_answer_need(asking: Bool, running: Bool) -> Bool:
  match asking running:
    case True{} False{}:
      True{}
    case _ _:
      False{}

def task_user_message_notifies(sent: Bool, to_user: Bool) -> Bool:
  match sent to_user:
    case True{} True{}:
      True{}
    case _ _:
      False{}

type GuideTopic is Data:
  TopicHandoffs{}
  TopicPreview{}
  TopicSchedule{}
  TopicGenerativeUi{}
  TopicWhiteboard{}
  TopicUnknown{}

def guide_topic_valid(t: GuideTopic) -> Bool:
  match t:
    case TopicUnknown{}:
      False{}
    case _:
      True{}
