import Base

# Formal model of Harness Relay's standalone single-chat requirements clarification ("Clarify first",
# `src/shared/chatClarify.ts`) and on-demand `relay_guide` topic coverage (`src/server/prompt.ts`).
#
# Invariants proved in LAWS.bend / PROOF.bend:
# 1. Active single-chat clarification (`Clarifying`, `Synthesizing`, `Ready`, `Failed`) ALWAYS forces
#    strictly read-only execution and blocks Auto Team design; `None` and `Done` never do.
# 2. Creating a chat in clarify-first mode requires standalone (`!in_project`), `auto_team`,
#    a non-empty first message, and no `/` skills.
# 3. Synthesizing a specification brief requires active clarification, idle chat, and a user answer
#    after a completed lead reply.
# 4. Launching the execution team requires active clarification, idle chat, and either a non-empty
#    brief or explicit `skip`.
# 5. Follow-up routing bar is suppressed while clarifying with a sole lead member (`agent_count <= 1`).
# 6. Edit-and-resend/rewind clears `Ready`, `Failed`, and `Synthesizing` back to `Clarifying`, never
#    mutating `Clarifying`, `Done`, or `None`.
# 7. Every supported `relay_guide` topic (`Handoffs`, `Preview`, `Schedule`, `GenerativeUi`) is known
#    and returns a full on-demand guide; unknown topics are rejected.

type ClarifyStatus is Data:
  StatusNone{}
  StatusClarifying{}
  StatusSynthesizing{}
  StatusReady{}
  StatusFailed{}
  StatusDone{}

def is_clarifying(s: ClarifyStatus) -> Bool:
  match s:
    case StatusNone{}:
      False{}
    case StatusDone{}:
      False{}
    case _:
      True{}

def forces_read_only(s: ClarifyStatus) -> Bool:
  is_clarifying(s)

def blocks_auto_team(s: ClarifyStatus) -> Bool:
  is_clarifying(s)

def creation_allowed(
  in_project: Bool,
  auto_team: Bool,
  has_first_msg: Bool,
  has_skills: Bool
) -> Bool:
  match in_project auto_team has_first_msg has_skills:
    case False{} True{} True{} False{}:
      True{}
    case _ _ _ _:
      False{}

def can_synthesize(active: Bool, running: Bool, user_answered_lead: Bool) -> Bool:
  match active running user_answered_lead:
    case True{} False{} True{}:
      True{}
    case _ _ _:
      False{}

def can_launch(active: Bool, running: Bool, has_brief: Bool, skip: Bool) -> Bool:
  match active running has_brief skip:
    case True{} False{} True{} _:
      True{}
    case True{} False{} False{} True{}:
      True{}
    case _ _ _ _:
      False{}

def shows_follow_up_route(active: Bool, has_multi_agents: Bool) -> Bool:
  match active has_multi_agents:
    case True{} False{}:
      False{}
    case _ _:
      True{}

def edit_clears_synthesis(s: ClarifyStatus) -> Bool:
  match s:
    case StatusReady{}:
      True{}
    case StatusFailed{}:
      True{}
    case StatusSynthesizing{}:
      True{}
    case _:
      False{}

type GuideTopic is Data:
  TopicHandoffs{}
  TopicPreview{}
  TopicSchedule{}
  TopicGenerativeUi{}
  TopicUnknown{}

def guide_topic_valid(t: GuideTopic) -> Bool:
  match t:
    case TopicUnknown{}:
      False{}
    case _:
      True{}
