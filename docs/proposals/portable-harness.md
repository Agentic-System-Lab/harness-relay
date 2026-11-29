**English** | [繁體中文](portable-harness.zh-TW.md)

# A portable harness: integrating agentic-stack, or borrowing its approach

> **Status: not started; a survey (2026-11-29) and a recommendation.** See [Proposals](README.md).

This survey answers two questions:

1. Can Harness Relay integrate directly with [agentic-stack](https://github.com/codejunkie99/agentic-stack)?
2. If not, can it borrow agentic-stack's approach, so that the user's agent setup travels: to another computer, to a teammate, or to the CLIs run directly outside Harness Relay?

It is based on:

- agentic-stack's `main` at `11a75e16` (2026-10-12). The newest release on GitHub is v0.19.1; `CHANGELOG.md` dates 0.20.0 to 2026-10-11, but GitHub has no release of it yet (`gh repo view`, 2026-11-29).
- Harness Relay's `design-followups` branch at `b2263571`. Line numbers in this document are for that commit. The fix described in section 4 came later, as `84c5b4d6` on the `research/agentic-stack` branch.

What it says of Harness Relay comes from reading the code and docs; agentic-stack was not installed and run.

## 1. Conclusion

**Do not integrate it directly; borrow its approach.** In detail:

- **Not recommended:** depending on agentic-stack, or having Harness Relay manage a project's `.agent/`. There are five reasons, detailed in section 5:
  1. Its memory relies on agents writing files in the working directory. That conflicts with Harness Relay's permissions, sandboxes, snapshots and parallel mode.
  2. Its Claude Code hooks run Python from `.agent/`, and hooks run outside Claude Code's sandbox. The survey found that Relay let those hooks run in every permission, read-only included, without asking, so an agent that rewrote those Python files had its code run outside the sandbox. That is fixed on this branch (see section 4): Relay now asks first, and an allowed turn may not change the files the hooks name. What those Python files import in turn (`.agent/memory/*.py`, `.agent/tools/*.py`) is still not covered.
  3. Its `.agent/` has the name of Antigravity's own project setup folder.
  4. Its permission check is wired to nothing: no adapter registers it as a hook, and its own Python loop does not call it.
  5. Harness Relay already has its own orchestration, scheduling, review and dashboards.
- **Recommended:** borrow its core idea, "the harness carries no knowledge; the knowledge is in files that git can keep, and each CLI needs only a thin shim", in three parts:
  1. **Take it in.** The tool library imports skills in the Agent Skills format, from dot folders such as `.agent/skills` too; long-term memory imports Markdown or JSONL, each imported note waiting for the user.
  2. **Take it out.** A new "Relay pack": team templates, the tool library, memory and team checks exported as a folder that git can keep, imported on another computer or by someone else. A pack holds no secret's value, and importing one runs nothing.
  3. **Use it outside Relay.** At the user's click, a pack is written as the files each CLI reads by itself (`AGENTS.md`, `.agents/skills/`), into a folder the user picks.

## 2. What agentic-stack is

agentic-stack is a `.agent/` folder put into a project, with installer scripts. It is licensed Apache-2.0. Its memory tools and hooks use the Python standard library only; its own Python loop (`harness/llm.py`) uses the `anthropic` and `openai` packages. It has about 2,300 stars on GitHub (`gh repo view`, 2026-11-29). What it aims for: "switching harnesses does not lose what the agent learned".

**Memory** has four layers, all files under `.agent/memory/`:

| Layer | What it holds |
| --- | --- |
| `working/` | The current task |
| `episodic/` | A JSONL record of every tool call |
| `semantic/` | Reviewed lessons (`lessons.jsonl`, rendered to `LESSONS.md`) |
| `personal/` | The user's preferences (`PREFERENCES.md`, `PROFILE.md`) |

- A nightly `auto_dream.py` clusters similar records into "candidate lessons". It only sorts mechanically and calls no model.
- The agent decides whether to accept a candidate with `graduate.py` / `reject.py`, always with a reason.
- v0.20 adds Markdown tracks (episodes, cases, foresight), and a stdio MCP server, `memory_mcp.py`, with four tools: `mem_context`, `mem_search`, `mem_save_turn`, `mem_save_fact`.

**Skills** are `.agent/skills/<name>/SKILL.md`:

- An `_index.md` and a `_manifest.jsonl` are always in context. The full SKILL.md is read only when its `triggers` match the task (progressive disclosure).
- Their front matter has only `name`, `version`, `triggers`, `tools`, `constraints` and the like: **none of the 16 skills in `.agent/skills` has a `description`**. The [Agent Skills specification](https://agentskills.io/specification) requires `name` and `description`, and puts other fields under `metadata`.

**Protocols** are three files:

- `permissions.md`: lists of what is allowed, needs approval, or is never allowed.
- `agents.json`: the CLIs work can be handed to, and their commands, such as `claude -p {prompt}` and `codex exec {prompt}`.
- `delegation.md`: rules for handing work to a subagent.

**Adapters**: one `adapter.json` per harness, listing the files written into the project and what to do when one is there already:

| Harness | What goes into the project |
| --- | --- |
| Claude Code | `CLAUDE.md`, and `.claude/settings.json`: five hooks, SessionStart, UserPromptSubmit, PostToolUse, Stop and SessionEnd, each running `python3 "$CLAUDE_PROJECT_DIR/.agent/…"`; Stop also runs `auto_dream.py` |
| Codex | `AGENTS.md`, and a `.agents/skills` → `.agent/skills` link |
| Copilot CLI | `AGENTS.md`, `.github/instructions/`, `.github/hooks/agentic-stack.json` (postToolUse, sessionEnd), and a `.github/skills` link |
| Cursor | `.cursor/rules/*.mdc`, with subagents and skills of its own |
| OpenCode | `AGENTS.md`, `opencode.json` (`instructions` and `permissions`) |
| Pi | `AGENTS.md`, `.pi/extensions/memory-hook.ts`, and a `.pi/skills` link |
| Antigravity | `ANTIGRAVITY.md` |

**And more:**

- `plan.py`: DAG orchestration, starting subprocesses with `agents.json`'s commands.
- `evolve.py`: "gated self-evolution".
- `proactive.py`: campaigns driven by cron.
- A data-layer dashboard, and "data flywheel" exports.
- `sync.py`: commits `.agent/memory` and other paths, then `pull --rebase` and `push`.
- A transfer wizard: memory packed into one curl line, for another environment.

**Its permissions are not enforced.** `pre_tool_call.py` first checks a tool schema's `blocked_targets` and `requires_approval`, then matches the words longer than 3 characters of each rule on `permissions.md`'s "never allowed" list against the tool call's description, and blocks on two or more matches (`.agent/harness/hooks/pre_tool_call.py:21-42`). But no adapter registers it as a PreToolUse-like hook. Its own Python loop defines an action seat that calls it (`harness/seats.py:69-71`), yet `conductor.py:25-27` uses only the memory, planning and capability seats. So `permissions.md` is, everywhere, only text for the agent to read.

## 3. Side by side

Most of what agentic-stack does, Harness Relay has a version of. The difference is where it lives: agentic-stack keeps it in the project's files; Harness Relay in its own database, given to each CLI every turn.

| agentic-stack | Harness Relay today | Difference |
| --- | --- | --- |
| Instruction files (`CLAUDE.md`, `AGENTS.md`, `.cursor/rules`) | Each CLI reads the working directory's instruction files by itself (`src/server/native.ts:436-453, 877-889, 1386-1409, 1470-1478`); the tool library's memory goes into the briefing every turn (`src/server/prompt.ts:444-450`) | Relay's memory works only in Relay |
| Skills (`.agent/skills`, and links for each CLI) | The tool library keeps only each skill folder's absolute path; every turn the briefing lists the name, description and path, and the agent reads the file itself (`src/server/tools.ts:291-301`, `src/server/prompt.ts:456`) | Relay copies no skill; the `description` is what tells an agent when to use one |
| Four memory layers, candidate lessons, review | Long-term memory (Labs, off by default, `src/server/memory.ts:50`): agents write `<remember>` / `<forget>` in their replies, kept in SQLite's `memories`; pinned notes go into every briefing, others are recalled by matching words (`src/shared/memory.ts`); the lead agent tidies them in the background. With "Keep notes members save or correct only once I keep them" on (off by default, `memory.ts:50`), a new note is `pending` until the user decides (`src/shared/types.ts:641`) | Relay's memory is in its database, not the project, with no import or export; the user's confirmation is optional |
| `memory_mcp.py` (stdio MCP) | The tool library takes stdio MCP servers, but has no `cwd` field: a path must be absolute (`src/server/tools.ts:557-607`) | See section 4 |
| PostToolUse records, `pre_tool_call` | The team checks' hooks: a command before and after tool calls, for Claude Code, Codex, Copilot, Muse Code and Pi (`HOOK_PROVIDERS`, `src/shared/types.ts:1829`); below full access in Relay's own sandbox with no network, with full access without one, not in read-only (`src/server/checkCommands.ts:22-26`) | Relay's hooks check; they do not record |
| `plan.py`, `agents.json`, personas | The orchestrator: turn modes, auto team, the lead agent's team design, team templates | Overlap |
| Loops' verifier / checker | Team checks, lead review | Overlap |
| Campaigns, cron | Automations, tracked goals | Overlap |
| The data-layer dashboard | AgentsView, plan usage in Settings | Overlap |
| `permissions.md` | Four permission levels, each CLI's OS sandbox, Relay's own sandbox, the outbox | Relay's are much stronger |
| `sync.py`, transfer | **None**: no export or import of settings, the tool library, memory or templates | **What Relay actually lacks** |

## 4. What happens today with agentic-stack in a project Relay works in

Inferred from the code and docs; the two Claude Code rows were also tried with the real CLI (claude 2.1.332).

| Part | What happens |
| --- | --- |
| `CLAUDE.md`, `AGENTS.md`, `.cursor/rules` | Each CLI reads them as usual. Grok only in a trusted folder; Muse Code only with full access; Pi runs with `--no-approve`, which never loads a project's `.pi/` or `.agents/skills` (`docs/open-agents.md:369`). |
| Claude Code's `.claude/settings.json` hooks | Before the fix: Relay did not restrict which settings files Claude Code loads, so these five hooks ran in every permission, read-only included, without asking, outside Claude Code's sandbox (`docs/sandboxing.md:540`). Trying it (claude 2.1.332) showed that a project's `apiKeyHelper` and `.mcp.json` servers run the same way as it starts. **The fix on this branch** (`claudeProjectGate()`, `src/server/agents/claude.ts`): below full access, before Claude Code starts, Relay asks the user, on a card that lists each file and the hooks, `apiKeyHelper` and the like in it. Allowed, they load as usual, and the turn may not change them. Refused, or in a turn that cannot ask (the lead agent's, a conversation that refuses automatically), Claude Code runs with `--setting-sources user`, without any of the project's own Claude Code setup, its `CLAUDE.md`, rules and skills included, and the chat says so. With full access they run as before. |
| The Python files the hooks run (`.agent/harness/hooks/*.py`, `.agent/memory/auto_dream.py`) | Relay's built-in protection is `PROJECT_AGENT_CONFIG`, used only by Relay's own sandbox (the open agents) and Copilot. So with Allow file changes or Approve for me, Claude Code, Codex, Grok, Cursor and Muse Code can write `.agent/`; Antigravity's writes in the working directory are asked about by Relay (`docs/sandboxing.md:67`). Before the fix, Claude Code itself could change those files, and PostToolUse ran the changed code outside the sandbox after each matching tool call of the same turn: a new path agentic-stack brings. **After the fix:** the fingerprint "always allow" holds for covers the files a hook's command names (`claudeHookFiles()`), so a change asks again, and the allowed turn may not write them (`Edit` deny rules and its sandbox's `denyWrite`). `scripts/cli-check.ts` tried it with the real Claude Code: without these rules the allowed turn changed the script its hook names, with them it could not. **Not covered yet:** what those files import or run in turn. agentic-stack's `claude_code_session.py` imports modules from `.agent/memory/` and `.agent/tools/`; an agent that changes them has its code run outside the sandbox at the next hook. The user can add `.agent/**` to the team checks' protected paths (`src/server/writeGuard.ts`), which each CLI refuses writing as far as it can. |
| Copilot's `.github/hooks/agentic-stack.json` | Below full access Relay asks the user before Copilot starts (`src/server/agents/copilot.ts:970-1043`). agentic-stack's Claude Code adapter alone makes it ask too, as its `.claude/settings.json` defines hooks (`copilot.ts:970-975`). "Always allow" holds for a fingerprint of each whole `.github/hooks` folder and the hook settings files, not of a program a hook runs elsewhere (`docs/architecture.md:505`), so a change to `.agent/…/copilot_cli_post_tool.py` does not ask again. Those hooks run in Copilot's sandbox, though, and Copilot cannot write a `.agent` that was there when its run started (`copilot.ts:671`; on macOS not against a command that renames the folder above it, `copilot.ts:70-75`). |
| `.agent/` is Antigravity's setup folder | Relay takes `.agent` as Antigravity's project setup (`AGY_ROOTS`, `src/server/agents/antigravity.ts:242-273`, `src/server/native.ts:1438`). So with agentic-stack installed, Antigravity reads `.agent/rules/*.md` today (`native.ts:1475`); whether it also loads `.agent/skills` was not checked. Below full access, a `mcp_config.json`, `hooks.json`, `plugins` or `plugins.json` in `.agent` makes Relay ask before it starts (`antigravity.ts:245`). agentic-stack makes none of those yet, but the two already share one folder. And the `ANTIGRAVITY.md` agentic-stack writes for Antigravity is, by what Relay knows of the files Antigravity reads (`native.ts:1470-1478`), not read. |
| The open agents (OpenCode, Goose, Cline, OpenHands, Pi) writing `.agent/memory/` | They cannot. With Allow file changes or Approve for me, `.agent` is on Relay's own sandbox's read-only list (`PROJECT_AGENT_CONFIG`, `src/server/relaySandbox.ts:762-793`). On Linux, where `.agent` is not there, the sandbox puts `/dev/null` in its place, so it cannot be made either (see `PHANTOM_NAMES` in `src/server/checkCommands.ts:40-58`). |
| Read-only | Agents cannot write memory as `CLAUDE.md` asks them to. After the fix, Relay asks in read-only too; allowed, Claude Code's hooks still write `.agent/memory/`, as no permission binds hooks. |
| Parallel mode | Each member works in a worktree of its own, writing its own `.agent/memory/`. Applying one member's result applies a patch (`src/server/workspace.ts:1811-1823`), so the others' memory changes are dropped; applying theirs as well most likely conflicts. The working directory's diff and the team checks' "who changed what" also fill with memory changes. |
| Several Claude Code members in one turn | Each member's Stop runs `auto_dream.py` once. It locks with `fcntl` (`.agent/memory/auto_dream.py:23-52`), so files stay whole on POSIX; on Windows there is no lock, only best effort. |
| The tool library importing `.agent/skills` | Pointed at the project's root, it finds none, for two reasons: `scanSkills` skips folders whose names start with a dot (`src/server/tools.ts:273`), and it looks only two levels down (`tools.ts:280`), never reaching `.agent/skills/<name>`. Pointed at `.agent/skills` itself, it imports them. With no `description`, the briefing lists only their names and paths (`prompt.ts:456`), so an agent cannot tell when to use which. |
| `memory_mcp.py` added to the tool library | It needs an absolute path, and points at one project's `.agent` only. Under Claude Code and Copilot, local MCP servers run outside the sandbox (`docs/sandboxing.md:540, 543`); Cursor and Antigravity have no sandbox at all (`docs/sandboxing.md:149, 541-542`); Codex was not checked. So the same "an agent changes the program, which later runs outside the sandbox" applies. |
| `plan.py` starting `claude -p` or `codex exec` in a member's turn | The CLI it starts inherits the member's environment, so the same CLI most likely runs as the same account. On macOS and Linux, Relay stopping the member stops its whole process group with it (`src/server/process.ts:149-152, 332-346`). But Relay sees none of its transcript or tokens, and maps no permission for it: below full access only the member's CLI's sandbox binds it (Copilot's lets commands reach the network; the commands Cursor and Antigravity are allowed run with no sandbox, `docs/sandboxing.md:67, 535`). |

## 5. Why not integrate directly

1. **Memory written in the working directory conflicts with Relay's model.** Relay's permissions, snapshots, diffs, parallel worktrees and team checks all take the working directory as the task's output. Memory files there make the changes the user sees noisy; the open agents and Copilot cannot write them; parallel mode drops or conflicts them. Supporting it would mean an exception to each CLI's writes, at a path that also holds the programs hooks run.
2. **It widens a known sandbox gap.** Claude Code's hooks always ran outside its sandbox, and agentic-stack puts the programs they run where agents can write. The fix on this branch has Relay ask the user, binds what the hooks name with a fingerprint, and protects those files in the allowed turn; the modules the hook programs import are still not covered. Closing it fully would mean adding `.agent/harness`, `.agent/tools` and `.agent/memory/*.py` to every CLI's protected paths, which would also keep agents from running the tools that write, such as `learn.py`. The better course is a design that keeps out, from the start, what agents can write and what then runs outside the sandbox, rather than patching holes one by one.
3. **The folder name collides with Antigravity's** (see section 4).
4. **Too much overlap.** Orchestration, scheduling, review, dashboards and permissions: Relay has its own, tied to its accounts, sandboxes and outbox. agentic-stack's are for when there is no Relay.
5. **Dependencies and platforms.** It needs Python 3; its locks are POSIX-only; its skills do not meet the Agent Skills specification; and it changes fast (v0.20 has no release yet).

What agentic-stack has and Relay lacks comes down to one thing: **setup and knowledge in files that travel**, to another computer, to a teammate, or to the CLIs outside Relay. That is worth borrowing.

## 6. Proposed design

### Principles

- **The master copy of the knowledge is in Relay.** Exporting files is for taking it along, not for agents to change it as they work. This follows the goals of [Shared memory](shared-memory.md): nothing an agent writes goes in without the user's consent, and Relay never writes into a CLI's own memory folders.
- **Existing formats.** Skills in the Agent Skills format; instructions in `AGENTS.md`; the rest JSON and Markdown. No four-layer structure of its own, as agentic-stack's.
- **Importing runs nothing.** What would run a program (an MCP server's command, a check's or hook's command) is shown to the user with its command, to tick, unticked by default.
- **Secrets travel by name only.** Their values stay in the credential store (`secrets.ts`). After an import the user fills them in again on a card, as with the secret cards of [Steps only the user can take](user-handoffs.md).

### Step 1: take in folders in the Agent Skills format

- Pointed at a project, `scanSkills` also starts from a fixed list of folders: `.agent/skills`, `.agents/skills`, `.claude/skills`, `.github/skills`. Other dot folders are still skipped.
- With no `description`, the first paragraph of the SKILL.md body stands in, and the tool library's row for the skill says "no description", so the user knows agents may use it poorly.
- Tests: `test/tools.test.ts` with dot folders and a skill with no description.

### Step 2: long-term memory's import and export

- Export: every note (or those filtered) as JSONL, with its text, scope, pin and state, and a Markdown copy to read.
- Import from:
  - Relay's own export (JSONL).
  - A plain Markdown list, one note per item.
  - agentic-stack: only the accepted lessons of `semantic/lessons.jsonl` that are neither retracted nor superseded, and `personal/PREFERENCES.md` and `PROFILE.md`.
- Whether or not "Keep notes … only once I keep them" is on, every imported note is `pending`, waiting in long-term memory's list for the user. What `MEMORY_LIMITS` leaves no room for is skipped, saying how many.
- A note's `cwd` is an absolute path on this computer. Exported, it becomes a path relative to a git repository's root, the repository named by its remote URL; imported, it is matched to a folder on this computer, and one with no match becomes "every folder", or the user picks one.

### Step 3: the Relay pack (export and import)

A pack is a folder, ready to commit to git:

```text
relay-pack/
  pack.json            # format version, when it was made, which parts it holds
  templates/<id>.json  # team templates: members, roles, turn mode, each member's CLI kind and model family, tools
  skills/<name>/…      # the skills' contents (copied in, Agent Skills format)
  mcp.json             # MCP servers: command or URL, arguments, and the names of their variables and headers (no values)
  memory/all.md        # the tool library's memory, the part for every agent
  memory/<cli>.md      #   and each CLI's
  notes.jsonl          # long-term memory (step 2's format)
  checks.json          # default team checks and hooks
```

- **Not in it:** CLI accounts and sign-ins, API keys and other secrets' values, model connections' keys, conversations, anything in the `data/` folder, automations' webhook tokens. Whether automations go in at all is an open question.
- **Importing** lists every item for the user to tick, as the "Organize groups" suggestions do.
  - An item named as an existing one shows the differences.
  - A template that uses a CLI or account this computer lacks moves to one it has and says so, as the template editor does today (`template.moved` in `src/web/locales/en.ts`).
  - Skills are copied to a place of Relay's own in the `data/` folder, and the tool library keeps that place.
- Where: Settings → Advanced, a new "Packs" section. The HTTP API: `POST /api/pack/export` and `POST /api/pack/import` (a preview first, then applying it), both under `/api/`.

### Step 4: written as the files each CLI reads

So that a pack works outside Relay too: at the user's click, the pack is written into a folder the user picks.

- A section of `AGENTS.md`, between markers; only that section changes. It holds the tool library's memory and the pinned long-term notes.
- Skills in `.agents/skills/<name>/`.
- If needed, a `CLAUDE.md` holding only `@AGENTS.md`.

Rules:

- A diff is shown before anything is written.
- Written only at the user's click, only in that folder.
- No hooks, nor MCP server settings: those run programs.
- Never into a CLI's home or memory folders.

### Step 5 (later): a pack in the project

A repository carries a pack of its own (in `.relay/`, say), shared by the project's teammates. Only once:

- `.relay` is on `PROJECT_AGENT_CONFIG` and each CLI's protected paths, so agents cannot write it.
- It is asked about before it loads, as Copilot's project hooks are, bound to a fingerprint of its contents.
- A project pack's MCP servers never load: under Claude Code and Copilot they would run the project's programs outside the sandbox, and Cursor and Antigravity have no sandbox at all.

## 7. Approaches not taken

- **Shipping agentic-stack in Relay, or installing it in projects.** See section 5.
- **Agents writing memory files into the working directory as they work**, agentic-stack's `.agent/memory/` or a `.relay/memory/` of Relay's own. It conflicts with snapshots, parallel mode and permissions. Relay's `<remember>`, with the user's confirmation that can be turned on, covers the need.
- **An MCP tool with which agents save memory themselves, as `memory_mcp.py`.** [Shared memory](shared-memory.md) deferred a `remember` MCP tool, one reason being that a tool call returns before the user decides. Local MCP servers also run outside the sandbox under Claude Code and Copilot, and Cursor and Antigravity have no sandbox at all.
- **agentic-stack's keyword check of `permissions.md`.** Weaker than Relay's permissions and sandboxes.
- **Git sync by an agent's command** (`sync.py`'s own push). A pack is just a folder; whether git keeps it, and how it is synced, is the user's choice.
- **Linking skills into each CLI's native skills folder** (`.agents/skills` → `.agent/skills`, say). Relay delivers skills in the briefing, so every CLI gets them, those with no native skills too. With links, each CLI's read rules would need handling again, and a link may lead outside the working directory.

## 8. Open questions

1. Which portability matters most: another computer, a teammate, or the CLIs outside Relay? That decides whether step 3 or step 4 comes first.
2. Do automations go in a pack? They are tied to accounts, folders and trigger sources (mail accounts, GitHub), which another computer mostly needs set up again.
3. Should step 1 take agentic-stack's `triggers` (folded into the description, say), or keep to the Agent Skills specification?
4. Long-term memory's `cwd` names a repository by its remote URL: what of a repository with no remote?
5. Is step 5's project pack worth doing? If so, how does it divide the work with the CLIs' own files, `AGENTS.md` and `.claude/`?
6. ~~Claude Code runs a project's `.claude/settings.json` hooks in every permission, without asking.~~ Fixed on this branch (`claudeProjectGate()`, see section 4), and widened to `apiKeyHelper`, `.mcp.json` servers, and the project's skills, subagents and commands. Still open: should the fingerprint cover what a hook program imports, for example the whole folder of each file a hook names?

## 9. Using them together today

- Add only agentic-stack's skills to the tool library: point it at `.agent/skills`, and give each SKILL.md a `description`.
- Below full access, Relay asks before Claude Code starts. Refuse to keep those hooks from running: the turn then runs without any of the project's own Claude Code setup, `CLAUDE.md` included. Or leave out "hooks in settings files and plugins" for the Claude Code account in Settings, and let Relay's long-term memory keep what matters; that switch holds for the account in every permission, but `.mcp.json` servers and the rest are still asked about.
- Add `.agent/**` to the team checks' protected paths, so agents cannot change what the hooks run.
- Do not run a project with agentic-stack in parallel mode.
- Do not run `plan.py` or `sync.py` in a member's turn.
- To bring agentic-stack's lessons into Relay today, paste `LESSONS.md` into the tool library's memory by hand.
