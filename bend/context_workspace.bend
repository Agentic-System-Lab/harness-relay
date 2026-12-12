import Base
import ./permissions.bend as P

# Formal model of Context Workspace (`src/server/contextWorkspace.ts`):
# - Always-sandboxed `context_run` (fail-closed regardless of chat permission)
# - SSRF-safe `context_fetch` (HTTP(S) only, no embedded credentials, no nearby addresses)
# - File containment for `context_index` (`readIndexableFile`)
# - Conversation isolation for search / read
# - Non-blocking soft hook nudging (`withContextNudgeHooks`, `contextNudgeAfter`)

type CtxRunOutcome is Data:
  CtxRunSandboxed{}
  CtxRunRefused{}

# `context_run` ALWAYS runs in Harness Relay's OS sandbox, whatever the chat's permission
# (`ReadOnly`, `Edit`, `Full`), and fails closed on native Windows or when the sandbox is unavailable.
def context_run_outcome(is_native_windows: Bool, sandbox_ok: Bool, perm: P.Permission) -> CtxRunOutcome:
  match is_native_windows sandbox_ok:
    case False{} True{}:
      CtxRunSandboxed{}
    case _ _:
      CtxRunRefused{}

# Whether `context_fetch` allows fetching a URL hop (`parseFetchUrl` + `checkedAddresses`).
def context_fetch_allowed(
  is_http_or_https: Bool,
  has_url_creds: Bool,
  any_nearby_addr: Bool
) -> Bool:
  Bool.and(is_http_or_https, Bool.and(Bool.not(has_url_creds), Bool.not(any_nearby_addr)))

# Whether `context_index` (`readIndexableFile`) allows indexing a local file path.
def context_index_file_allowed(
  has_nul: Bool,
  inside_real_root: Bool,
  in_dot_git: Bool,
  is_protected: Bool,
  is_withheld: Bool,
  is_regular_file: Bool,
  is_binary: Bool,
  within_size_cap: Bool
) -> Bool:
  Bool.and(Bool.not(has_nul),
    Bool.and(inside_real_root,
      Bool.and(Bool.not(in_dot_git),
        Bool.and(Bool.not(is_protected),
          Bool.and(Bool.not(is_withheld),
            Bool.and(is_regular_file,
              Bool.and(Bool.not(is_binary), within_size_cap)))))))

# Whether a query in one conversation can see chunks indexed by another conversation.
def context_search_visible(same_conversation: Bool) -> Bool:
  same_conversation

# Whether `withContextNudgeHooks`'s `before` hook refuses a tool call:
# soft nudging NEVER adds a refusal of its own — only an inner team hook can refuse.
def context_nudge_refuses_before(nudge_enabled: Bool, has_team_hook: Bool, team_refused: Bool) -> Bool:
  Bool.and(has_team_hook, team_refused)

# Whether `contextNudgeAfter` emits a soft reminder after a tool call.
def context_nudge_fires(
  nudge_enabled: Bool,
  gateway_granted: Bool,
  under_turn_cap: Bool,
  call_failed: Bool,
  is_context_tool: Bool,
  over_output_threshold: Bool,
  is_nudgeable_tool: Bool
) -> Bool:
  Bool.and(nudge_enabled,
    Bool.and(gateway_granted,
      Bool.and(under_turn_cap,
        Bool.and(Bool.not(call_failed),
          Bool.and(Bool.not(is_context_tool),
            Bool.and(over_output_threshold, is_nudgeable_tool))))))
