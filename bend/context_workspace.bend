import Base
import ./permissions.bend as P
import ./projects.bend as Proj

# Formal model of Context workspace (`src/server/contextWorkspace.ts`, granted in `src/server/orchestrator.ts`):
# - `context_run`: granted with the chat's edit rights only, always run in Harness Relay's own sandbox, read-only and
#   with no network, or refused where that sandbox cannot start;
# - what Context workspace reads (`context_run`, `context_index`): at least what a member's own run may not read, at
#   every permission (`contextPlace()` against the turn's `projectDenials()`, `Proj.scan_protects`);
# - `context_fetch`'s network reach: by the chat's permission and the answers about each host it is led to
#   (`fetchSafeUrl()`'s `approveHost`, the orchestrator's `requestApproval()`, `Perm.approval_review_gate`);
# - `context_index`'s file reads (`readIndexableFile()`): refused before the file is opened; below full access read
#   only inside Harness Relay's own sandbox, or refused (native Windows, a computer where it does not start);
# - steering and capture through the CLIs' own hooks (`withContextHooks()`).

def is_full(p: P.Permission) -> Bool:
  match p:
    case P.ReadOnly{}:
      False{}
    case P.Edit{}:
      False{}
    case P.Full{}:
      True{}

# --- `context_run`: its grant and what a call does ----------------------------

# The turn's grant of `context_run` (group `contextRun`, `contextRunOn` in orchestrator.ts): the tool library's row on,
# a chat that may edit files, not native Windows, and Harness Relay's sandbox not known to be unavailable
# (`contextRunKnown()`: its last answer, never waited for; a computer not asked yet is given it, and the run refuses there).
def context_run_granted(on: Bool, perm: P.Permission, windows: Bool, known_unavailable: Bool) -> Bool:
  match on:
    case False{}:
      False{}
    case True{}:
      match perm:
        case P.ReadOnly{}:
          False{}
        case P.Edit{}:
          Bool.and(Bool.not(windows), Bool.not(known_unavailable))
        case P.Full{}:
          Bool.and(Bool.not(windows), Bool.not(known_unavailable))

type CtxRunOutcome is Data:
  CtxRunSandboxed{}
  CtxRunRefused{}

def sandboxed_or_refused(windows: Bool, sandbox_ok: Bool) -> CtxRunOutcome:
  match windows sandbox_ok:
    case False{} True{}:
      CtxRunSandboxed{}
    case _ _:
      CtxRunRefused{}

# What a call of `context_run` does (its `run` in `contextTools()`, then `runInContextSandbox()`): refused in a
# read-only chat, even if called there (its grant never has it); elsewhere run in Harness Relay's own sandbox, or
# refused where that cannot start (native Windows, a sandbox that is unavailable): never outside it.
def context_run_outcome(perm: P.Permission, windows: Bool, sandbox_ok: Bool) -> CtxRunOutcome:
  match perm:
    case P.ReadOnly{}:
      CtxRunRefused{}
    case P.Edit{}:
      sandboxed_or_refused(windows, sandbox_ok)
    case P.Full{}:
      sandboxed_or_refused(windows, sandbox_ok)

def run_is_refused(o: CtxRunOutcome) -> Bool:
  match o:
    case CtxRunRefused{}:
      True{}
    case CtxRunSandboxed{}:
      False{}

# The permission Harness Relay's sandbox is given for a `context_run`, and for `context_index`'s read inside it
# (`RelaySandboxSpec.permission` in `runInContextSandbox()`): read-only, whatever the chat's.
def context_sandbox_perm(perm: P.Permission) -> P.Permission:
  match perm:
    case P.ReadOnly{}:
      P.ReadOnly{}
    case P.Edit{}:
      P.ReadOnly{}
    case P.Full{}:
      P.ReadOnly{}

# Whether that sandbox reaches any host (`RelaySandboxSpec.allowedHosts`, which is empty), or writes in the working
# directories (`writable`, also empty: only its own temporary folder).
def context_sandbox_hosts(perm: P.Permission) -> Bool:
  match perm:
    case P.ReadOnly{}:
      False{}
    case P.Edit{}:
      False{}
    case P.Full{}:
      False{}

def context_sandbox_writes_cwd(perm: P.Permission) -> Bool:
  match perm:
    case P.ReadOnly{}:
      False{}
    case P.Edit{}:
      False{}
    case P.Full{}:
      False{}

# Whether `context_index` reads a file's bytes inside that sandbox once `readIndexableFile()` checked it without
# opening it (`readFileInContextSandbox()`): below full access, where the sandbox runs.
def context_index_reads_in_sandbox(perm: P.Permission, windows: Bool, sandbox_ok: Bool) -> Bool:
  match perm:
    case P.Full{}:
      False{}
    case P.Edit{}:
      Bool.and(Bool.not(windows), sandbox_ok)
    case P.ReadOnly{}:
      Bool.and(Bool.not(windows), sandbox_ok)

# Whether `context_index` indexes a file given by its path at all: with full access, or where the sandbox runs.
# Below full access where it does not (native Windows, a computer where it does not start), a file is refused and
# only text is indexed: the server's own open could be led by a swap to a file it holds open, or on Windows by a
# link to another computer's share.
def context_index_reads_file(perm: P.Permission, windows: Bool, sandbox_ok: Bool) -> Bool:
  match perm:
    case P.Full{}:
      True{}
    case P.Edit{}:
      Bool.and(Bool.not(windows), sandbox_ok)
    case P.ReadOnly{}:
      Bool.and(Bool.not(windows), sandbox_ok)

# Whether the server opens that file itself: with full access only (below it, where the sandbox runs, it only checks it).
def context_index_server_opens(perm: P.Permission, windows: Bool, sandbox_ok: Bool) -> Bool:
  match perm:
    case P.Full{}:
      True{}
    case P.Edit{}:
      False{}
    case P.ReadOnly{}:
      False{}

# --- What Context workspace may not read, against a member's own run ------------

# A path, as a project chat's runs see it (orchestrator.ts's `projectDenials()` and `contextPlace()`, protect.ts).
type CtxPath is Data:
  # Harness Relay's own files (`protectedReads()`: its database and key, its temporary folder, the browser profiles,
  # Cua's home, the project inputs).
  RelayOwnPath{}
  # The relay sandbox's run folders (`relaySandboxDirs()`), where a fixed command's secrets are while it runs.
  RunFolderPath{}
  # Another chat's worktree (`data/worktrees/<chat>`, `projectDenials()`).
  OtherWorktreePath{}
  # The project's git folders (`projectGitPaths()`).
  ProjectGitPath{}
  # A file of the project's folder, as the walk for its secret files saw it (`secretScan()`, `coverAll()`).
  ProjectFilePath{reach: Proj.ScanReach, matches: Bool, covered: Bool}
  # A file of the turn's own working directories.
  OwnPath{}

def kept_below_full(p: CtxPath) -> Bool:
  match p:
    case RelayOwnPath{}:
      True{}
    case RunFolderPath{}:
      True{}
    case OtherWorktreePath{}:
      True{}
    case ProjectGitPath{}:
      True{}
    case ProjectFilePath{r, m, c}:
      Proj.scan_protects(r, m, c)
    case OwnPath{}:
      False{}

# Whether a member's own run may not read a path (orchestrator.ts's turn): below full access its sandbox is told
# `agentProtectedReads()` (an open agent's, `protectedReads()` and the relay sandbox's private roots) and
# `projectDenials()`; at full access it runs with no sandbox and reads everything.
def turn_keeps(perm: P.Permission, p: CtxPath) -> Bool:
  match perm:
    case P.Full{}:
      False{}
    case P.Edit{}:
      kept_below_full(p)
    case P.ReadOnly{}:
      kept_below_full(p)

# Where `contextPlace()` puts a path: among its protected paths (`protectedReads()` and `projectDenials(conv, true)`),
# among its private roots (the open agents' homes, the relay sandbox's run folders, `data/worktrees`: unreadable but
# for the turn's own folders in them), or in neither. It looks at no permission.
type PlaceList is Data:
  PlaceProtected{}
  PlacePrivate{}
  PlaceNone{}

def place_of_walk(kept: Bool) -> PlaceList:
  match kept:
    case True{}:
      PlaceProtected{}
    case False{}:
      PlaceNone{}

def context_place_list(p: CtxPath) -> PlaceList:
  match p:
    case RelayOwnPath{}:
      PlaceProtected{}
    case RunFolderPath{}:
      PlacePrivate{}
    case OtherWorktreePath{}:
      PlaceProtected{}
    case ProjectGitPath{}:
      PlaceProtected{}
    case ProjectFilePath{r, m, c}:
      place_of_walk(Proj.scan_protects(r, m, c))
    case OwnPath{}:
      PlaceNone{}

def is_own(p: CtxPath) -> Bool:
  match p:
    case OwnPath{}:
      True{}
    case _:
      False{}

# What Harness Relay's sandbox, and `readIndexableFile()`, let a run read, by the list of its place a path is in.
def place_reads(list: PlaceList, own: Bool) -> Bool:
  match list:
    case PlaceProtected{}:
      False{}
    case PlacePrivate{}:
      own
    case PlaceNone{}:
      True{}

# Whether Context workspace may not read a path (`context_run` in its sandbox, `context_index` through
# `readIndexableFile()` and, below full access, the sandbox again): the same place at every permission.
def context_keeps(+p: CtxPath) -> Bool:
  Bool.not(place_reads(context_place_list(p), is_own(p)))

# --- `context_fetch`: which hosts it reaches -------------------------------------

# Who answers a question about a host (`GatewayContext.ask`, the orchestrator's `requestApproval()`).
type HostAsk is Data:
  # The conversation's approvals are `deny`: its turns have no `ask`.
  AskNobody{}
  # A run the user may be watching.
  AskAttended{}
  # An automation's run (`refuseApprovals`).
  AskUnattended{}

# The answers about one host: always allowed in this conversation (an allow rule of kind `fetch` keyed by the host,
# `approvalKeys()`), approved by the lead member's review (Approve for me), allowed by the user when asked.
type HostVerdict is Data:
  HostVerdict{always: Bool, lead_approved: Bool, user_allows: Bool}

def answer_of(o: P.ApprovalOutcome, user: Bool) -> Bool:
  match o:
    case P.AutoApproved{}:
      True{}
    case P.AskUser{}:
      user
    case P.RefuseUnattended{}:
      False{}

# Whether a question about a host is answered yes (`requestApproval()`): an allow rule lets it through at once; then
# the lead member's review decides as for any request (`Perm.approval_review_gate`: a fetch is no publish, no grant and
# not opaque); a run nobody watches refuses what is left, the user never asked.
def asked_host_allowed(unattended: Bool, v: HostVerdict) -> Bool:
  match v:
    case HostVerdict{True{}, _, _}:
      True{}
    case HostVerdict{False{}, lead, user}:
      answer_of(P.approval_review_gate(P.ApprovalReq{False{}, False{}, False{}, unattended, lead}), user)

def asked_by(ask: HostAsk, v: HostVerdict) -> Bool:
  match ask:
    case AskNobody{}:
      False{}
    case AskAttended{}:
      asked_host_allowed(False{}, v)
    case AskUnattended{}:
      asked_host_allowed(True{}, v)

# Whether `context_fetch` may reach a host (its `approveHost` in `contextTools()`): at full access without a question;
# below it only once the host was allowed, so a conversation that asks nobody reaches none.
def host_allowed(perm: P.Permission, ask: HostAsk, v: HostVerdict) -> Bool:
  match perm:
    case P.Full{}:
      True{}
    case P.Edit{}:
      asked_by(ask, v)
    case P.ReadOnly{}:
      asked_by(ask, v)

# Whether a URL's hop may be sent at all (`parseFetchUrl()`, `checkedAddresses()`): http(s), no credentials in the
# URL, and every address its host resolves to public (no loopback, private, link-local or metadata address).
def context_fetch_url_allowed(is_http: Bool, has_creds: Bool, any_nearby: Bool) -> Bool:
  Bool.and(is_http, Bool.and(Bool.not(has_creds), Bool.not(any_nearby)))

# Whether a hop is sent (`fetchSafeUrl()`): its URL checked, its host allowed, then its addresses checked: whatever the
# permission, no address nearby.
def context_fetch_hop_sent(perm: P.Permission, ask: HostAsk, v: HostVerdict, is_http: Bool, has_creds: Bool, any_nearby: Bool) -> Bool:
  Bool.and(context_fetch_url_allowed(is_http, has_creds, any_nearby), host_allowed(perm, ask, v))

# What a fetch whose first host answers with a redirect reaches (`fetchSafeUrl()`): each host is asked about before it
# is reached, the first and each new one a redirect leads to; one already allowed in this fetch is not asked again.
type FetchReach is Data:
  ReachNone{}
  ReachFirst{}
  ReachBoth{}

def reach_of(first_ok: Bool, second_ok: Bool) -> FetchReach:
  match first_ok:
    case False{}:
      ReachNone{}
    case True{}:
      match second_ok:
        case False{}:
          ReachFirst{}
        case True{}:
          ReachBoth{}

def second_allowed(same_host: Bool, perm: P.Permission, ask: HostAsk, second: HostVerdict) -> Bool:
  match same_host:
    case True{}:
      True{}
    case False{}:
      host_allowed(perm, ask, second)

def context_fetch_reach(+perm: P.Permission, +ask: HostAsk, first: HostVerdict, second: HostVerdict, same_host: Bool) -> FetchReach:
  reach_of(host_allowed(perm, ask, first), second_allowed(same_host, perm, ask, second))

def reaches_any(r: FetchReach) -> Bool:
  match r:
    case ReachNone{}:
      False{}
    case _:
      True{}

def reaches_second(r: FetchReach) -> Bool:
  match r:
    case ReachBoth{}:
      True{}
    case _:
      False{}

# --- `context_index`: a file read, refused before it is opened --------------------

type CtxIndexOutcome is Data:
  # Refused on what was checked before the file was opened.
  IndexRefusedUnopened{}
  # Opened, then refused on what it holds (a binary file).
  IndexRefusedOpened{}
  IndexRead{}

def index_checks_pass(
  has_nul: Bool,
  inside_root: Bool,
  in_dot_git: Bool,
  is_kept: Bool,
  is_regular: Bool,
  is_withheld: Bool,
  multi_link: Bool,
  within_size: Bool
) -> Bool:
  Bool.and(Bool.not(has_nul),
    Bool.and(inside_root,
      Bool.and(Bool.not(in_dot_git),
        Bool.and(Bool.not(is_kept),
          Bool.and(is_regular,
            Bool.and(Bool.not(is_withheld),
              Bool.and(Bool.not(multi_link), within_size)))))))

def after_checks(pass: Bool, is_binary: Bool) -> CtxIndexOutcome:
  match pass:
    case False{}:
      IndexRefusedUnopened{}
    case True{}:
      match is_binary:
        case True{}:
          IndexRefusedOpened{}
        case False{}:
          IndexRead{}

# `readIndexableFile()`: all is checked before the file is opened, in this order: a NUL in the path, a real path
# inside a working directory, no `.git` folder on its way (any spelling), not kept by the conversation's place
# (`context_keeps`), a regular file (never a FIFO or a device, which would hold the server), not a file the server
# withholds (`withheldFileKeys()`: closing a descriptor to it would drop the server's own locks on it), one link only,
# within the size limit. Once opened, a binary file is refused.
def context_index_outcome(
  has_nul: Bool,
  inside_root: Bool,
  in_dot_git: Bool,
  is_kept: Bool,
  is_regular: Bool,
  is_withheld: Bool,
  multi_link: Bool,
  within_size: Bool,
  is_binary: Bool
) -> CtxIndexOutcome:
  after_checks(index_checks_pass(has_nul, inside_root, in_dot_git, is_kept, is_regular, is_withheld, multi_link, within_size), is_binary)

def is_unopened(o: CtxIndexOutcome) -> Bool:
  match o:
    case IndexRefusedUnopened{}:
      True{}
    case _:
      False{}

# --- Steering and capture through the CLIs' own hooks (`withContextHooks()`) -----

# The CLIs, by how their hooks run.
type CtxHookCli is Data:
  # Claude Code (`CONTEXT_CAPTURE_PROVIDERS`): hooks answered in its own process, which may replace a call's result.
  HookClaude{}
  # Pi (`CONTEXT_CAPTURE_PROVIDERS`): its gate extension, which may replace a call's result. The gate asks about calls
  # (`piGated()`) below full access, or whenever the team has before hooks of any kind (on edits only too); Pi has
  # Harness Relay's tools, and so Context workspace's hooks, at full access only (`GATEWAY_FULL_ACCESS_ONLY`).
  HookPi{}
  # Codex and Copilot (`CONTEXT_HOOKS`): a program starts for each hooked call; an after hook's answer may give the model
  # other text in place of the call's result (Codex's `decision: block`, Copilot's `modifiedResult`), or add words to it
  # (`additionalContext`).
  HookProgramBoth{}
  # Muse Code: a program starts for each hooked call, and an after hook's answer is given to the model in place of the
  # call's result.
  HookProgramReplaces{}
  # Every other CLI: no hooks.
  HookNone{}

# Whether a CLI starts a program for each hooked call (Codex, Copilot, Muse Code).
def per_program(cli: CtxHookCli) -> Bool:
  match cli:
    case HookClaude{}:
      False{}
    case HookPi{}:
      False{}
    case HookProgramBoth{}:
      True{}
    case HookProgramReplaces{}:
      True{}
    case HookNone{}:
      False{}

# A call a CLI's hook is asked about: a shell command, whether it would only print a whole web page into the agent's
# context (`pageDumpUrl()`: `curl` with quiet flags, or `wget` printing to its output, and one http(s) URL, alone on
# the line: no pipe, redirect, output file, method, header or second command), and whether `context_fetch` could read
# that page as far as the hook can tell at the turn's permission (`hook_fetchable`); or any other call.
type CtxHookCall is Data:
  HookCommand{page_dump: Bool, fetchable: Bool}
  HookOther{}

def page_dump_of(call: CtxHookCall) -> Bool:
  match call:
    case HookCommand{d, f}:
      d
    case HookOther{}:
      False{}

def fetchable_of(call: CtxHookCall) -> Bool:
  match call:
    case HookCommand{d, f}:
      f
    case HookOther{}:
      False{}

# Whether Context workspace's own `before` hook asks a name server about a page's host (`contextSteerBefore()`'s
# `lookUp`): with full access only. Below it, a host name the agent wrote (one that could carry a secret to a name
# server) reaches none before someone is asked, as `context_fetch` asks before its own lookup.
def steer_looks_up(full: Bool) -> Bool:
  full

# What the hook can tell of whether `context_fetch` could read a page, a command's `fetchable`: by its URL's text
# (`fetchableUrl()`: no user or password, a host that is no local name and no address on this computer or a private
# network), and, where it looks the host up, by the lookup finding it public too (`checkedAddresses()`). Below full
# access an intranet name that looks public is so refused too, and the refusal says how to read a private page.
def hook_fetchable(full: Bool, by_text: Bool, found_public: Bool) -> Bool:
  Bool.and(by_text, Bool.or(Bool.not(steer_looks_up(full)), found_public))

# What Context workspace's own `before` hook refuses, naming `context_fetch` (`contextSteerBefore()`): a page dump that
# `context_fetch` could read. A page it could not read (`curl localhost:3000`, an intranet name, a URL with a password)
# goes on as it would.
def steer_target(call: CtxHookCall) -> Bool:
  match call:
    case HookCommand{d, f}:
      Bool.and(d, f)
    case HookOther{}:
      False{}

type HookWhen is Data:
  HookBefore{}
  HookAfter{}

# Whether the hooks a CLI is started with list shell commands (`kinds()`), given whether the team's own hooks cover them
# and whether a hook program can be had (`program`: the team's hooks, of any kind, or the gateway's grant, in a run
# where the team's hooks could run: one that may write, not on native Windows): Claude Code's always, before and after;
# Pi's after always, before only as the team's (Context workspace adds no before kind to Pi's, as one would turn its
# gate on, `piGated()`); a CLI that starts a program per hook before a call only as the team's, so that no program
# starts before every command for Context workspace, and after one wherever a program can be had; a CLI with no hooks,
# never.
def command_kind_asked(cli: CtxHookCli, when: HookWhen, team_covers: Bool, program: Bool) -> Bool:
  match cli when:
    case HookClaude{} _:
      True{}
    case HookPi{} HookAfter{}:
      True{}
    case HookPi{} HookBefore{}:
      team_covers
    case HookProgramBoth{} HookBefore{}:
      team_covers
    case HookProgramBoth{} HookAfter{}:
      Bool.or(team_covers, program)
    case HookProgramReplaces{} HookBefore{}:
      team_covers
    case HookProgramReplaces{} HookAfter{}:
      Bool.or(team_covers, program)
    case HookNone{} _:
      False{}

# Whether a CLI asks its hook about a shell command before running it, so that a refusal stops it: where its hooks list
# commands before a call (`command_kind_asked`), but for Pi, whose gate asks about every call when it asks at all
# (`piGated()`): at full access, the only access Pi has these hooks at, whenever the team has before hooks of any kind
# (`team_any_before`), on commands or not.
def asked_before(cli: CtxHookCli, team_covers: Bool, team_any_before: Bool) -> Bool:
  match cli:
    case HookClaude{}:
      command_kind_asked(HookClaude{}, HookBefore{}, team_covers, False{})
    case HookPi{}:
      team_any_before
    case HookProgramBoth{}:
      command_kind_asked(HookProgramBoth{}, HookBefore{}, team_covers, False{})
    case HookProgramReplaces{}:
      command_kind_asked(HookProgramReplaces{}, HookBefore{}, team_covers, False{})
    case HookNone{}:
      command_kind_asked(HookNone{}, HookBefore{}, team_covers, False{})

# Whether Context workspace's own `before` hook refuses a call (`contextSteerBefore()`), naming `context_fetch`: only a
# page dump `context_fetch` could read, and only where the CLI asks about the call (for Pi, where its gate asks; for a
# CLI that starts a program per hook, where the team's hooks cover commands already).
def steer_refuses(cli: CtxHookCli, team_covers: Bool, team_any_before: Bool, call: CtxHookCall) -> Bool:
  Bool.and(asked_before(cli, team_covers, team_any_before), steer_target(call))

# The turn's `before` hook: the team's refusal first (its hook asked about the call and refused it), then Context
# workspace's.
def context_before_refuses(team_refuses: Bool, cli: CtxHookCli, team_covers: Bool, team_any_before: Bool, call: CtxHookCall) -> Bool:
  Bool.or(team_refuses, steer_refuses(cli, team_covers, team_any_before, call))

# Whether a call's output is replaced by its start, its end and the source it was indexed as (`replaceOutput`,
# `captureCommandOutput()`), where the CLI's after hook is given (`command_kind_asked`): only for a CLI whose hook may
# give the model other text in place of the result (`CONTEXT_CAPTURE_PROVIDERS`); never for a call that keeps its result
# (`kept`, `HookResult.keepsResult`: one Claude Code or Copilot set aside itself, one from Codex's code mode, whose
# script would see its call fail); never for a command that only prints files it names (`prints`, `printsFiles()`: the
# agent asked for them whole), nor one whose output was set aside already this turn (`again`: run again, it is wanted
# whole); only a shell command's, never a Context workspace tool's (`context_*`), and only past `captureOutputChars`.
def capture_of(kept: Bool, prints: Bool, again: Bool, is_command: Bool, is_context_tool: Bool, over_threshold: Bool) -> Bool:
  Bool.and(Bool.not(kept),
    Bool.and(Bool.not(prints),
      Bool.and(Bool.not(again),
        Bool.and(is_command, Bool.and(Bool.not(is_context_tool), over_threshold)))))

def capture_replaces(cli: CtxHookCli, kept: Bool, prints: Bool, again: Bool, is_command: Bool, is_context_tool: Bool, over_threshold: Bool) -> Bool:
  match cli:
    case HookClaude{}:
      capture_of(kept, prints, again, is_command, is_context_tool, over_threshold)
    case HookPi{}:
      capture_of(kept, prints, again, is_command, is_context_tool, over_threshold)
    case HookProgramBoth{}:
      capture_of(kept, prints, again, is_command, is_context_tool, over_threshold)
    case HookProgramReplaces{}:
      capture_of(kept, prints, again, is_command, is_context_tool, over_threshold)
    case HookNone{}:
      False{}

def nudge_of(sent: Nat, failed: Bool, is_command: Bool, is_context_tool: Bool, over_threshold: Bool) -> Bool:
  Bool.and(is_command,
    Bool.and(Bool.not(is_context_tool),
      Bool.and(over_threshold, Bool.and(Bool.not(failed), Nat.is_lt(sent, 3n)))))

# The note after a long output (`contextNudgeAfter()`): only where the output could not be set aside, the call keeping
# its result (`kept`), and only for a CLI that adds an after hook's words to the result (Codex, Copilot), never for
# Muse Code, which would get the note in place of the output; never for a command that only prints files (`prints`);
# a shell command that did not fail, not Context workspace's, past `nudgeOutputChars`, while fewer than
# `nudgeMaxPerTurn` (3) were sent this turn.
def nudge_fires(cli: CtxHookCli, kept: Bool, prints: Bool, sent: Nat, failed: Bool, is_command: Bool, is_context_tool: Bool, over_threshold: Bool) -> Bool:
  match cli:
    case HookClaude{}:
      False{}
    case HookPi{}:
      False{}
    case HookProgramBoth{}:
      Bool.and(kept, Bool.and(Bool.not(prints), nudge_of(sent, failed, is_command, is_context_tool, over_threshold)))
    case HookProgramReplaces{}:
      False{}
    case HookNone{}:
      False{}

# Whether a turn whose CLI could not take its hooks (`HooksUnavailableError`: no hook program, a Codex that cannot
# protect them, a Copilot that did not list them before reaching its model) runs again without them
# (`withoutOptionalHooks()`): only when they were Context workspace's own alone (`TurnHooks.optional`), and never once
# the turn was stopped. A turn that cannot have the team's hooks fails as before.
def runs_without_hooks(optional: Bool, unavailable: Bool, stopped: Bool) -> Bool:
  Bool.and(optional, Bool.and(unavailable, Bool.not(stopped)))

# Whether a turn's hooks are optional (`TurnHooks.optional`): only Context workspace's own, the team's having none.
def optional_of(team_hooks: Bool) -> Bool:
  Bool.not(team_hooks)
