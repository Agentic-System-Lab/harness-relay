# AGENTS.md

Guidance for coding agents (Claude Code, Codex, Grok and others) working in this repository. People should start with the [README](README.md), [CONTRIBUTING.md](CONTRIBUTING.md) and the [developer guide](docs/developer-guide.md).

This file keeps what every change needs: the commands, the rules and the gotchas. How each part works is in the docs it links to, which are kept up to date and go deeper: read the ones your change touches before you start.

## What this is

Harness Relay is a local web app, a task assistant: in one chat, the real `claude`, `codex`, `grok`, `agy` (Antigravity), `copilot` (GitHub Copilot CLI) and `muse` (Muse Code) CLIs, and five open-source coding-agent CLIs (OpenCode, Goose, Cline, OpenHands, Pi: the "open agents"), work with the user and with each other. The open agents have no sign-in in Harness Relay: they run on the model backends the user sets up, and below full access inside Harness Relay's own OS sandbox.

- **Server**: Node.js ≥ 24.11, TypeScript, [Hono](https://hono.dev), run with `tsx` (no build step). It owns conversations, decides who speaks next, spawns the agent CLIs and stores everything in SQLite (`node:sqlite`). The CLIs do the inference, but for RLM mode's sub-model (`src/server/llmQuery.ts`), which the server asks itself.
- **Client**: React 19 + Vite, live updates over Server-Sent Events.

| Doc | Read it for |
| --- | --- |
| [docs/architecture.md](docs/architecture.md) | Components, conversation model, turn scheduling, CLI adapters, approvals, projects, tools, workspaces, security, known limitations |
| [docs/developer-guide.md](docs/developer-guide.md) | [Project layout](docs/developer-guide.md#project-layout) (every file of `src/`), running, request flow, HTTP API, adding a CLI, database, prompts, translations, tests, CI, releasing |
| [docs/open-agents.md](docs/open-agents.md) | The open agents: model backends, their homes, the generic ACP turn, permissions, the relay sandbox, one section per agent |
| [docs/sandboxing.md](docs/sandboxing.md) | Every OS sandbox the runs use, Harness Relay's own included, by platform |
| [docs/adding-a-coding-agent.md](docs/adding-a-coding-agent.md) | Adding a coding-agent CLI, step by step |
| [docs/docker.md](docs/docker.md), [docs/codespaces.md](docs/codespaces.md) | The Docker image and the dev container |
| [design/design-language.md](design/design-language.md), [site/DESIGN-GUIDELINES.md](site/DESIGN-GUIDELINES.md) | Anything users see: the app, the website, the user docs |
| [e2e/README.md](e2e/README.md), [desktop/README.md](desktop/README.md) | Every end-to-end scenario; the desktop app (Electron) |

## Commands

| Command | What it does |
| --- | --- |
| `npm install` | Install dependencies (`npm install --prefix desktop` once, for the desktop app only) |
| `npm run dev` | API server on :8789 + Vite on :5173, the next free ports when taken ([Running](docs/developer-guide.md#running)) |
| `npm start` | One process: API + built UI on :8787; prints a one-time sign-in link (`npm run login` prints another) |
| `npm run build` | Build the UI into `dist/web` |
| `npm run typecheck` | `tsc --noEmit` over `src`, `test`, `scripts`, `e2e` and the config files |
| `npm run format` | Format with Prettier (`format:check` checks only, as CI does) |
| `npm test`, `npx vitest test/store.test.ts` | All Vitest tests (offline), or one file |
| `npm run test:regression`, `test:regression:security`, `test:regression:perf`, `test:regression:e2e` | All security, concurrency, formal-verification, and performance regression suites (also run unconditionally on every PR in CI) |
| `npm run test:e2e`, `npx playwright test e2e/specs/chat.spec.ts` | End-to-end tests (Playwright, fake CLIs), or one spec; `npm run test:e2e:install` once for their Chromium ([End-to-end tests](docs/developer-guide.md#end-to-end-tests)) |
| `E2E_LIVE_OLLAMA=<url>/v1 npm run test:e2e:live` | Live tests: the real CLIs on your own model server; never on CI ([Live tests](docs/developer-guide.md#live-tests)) |
| `npm run bend:check` | Check the Bend 2 proofs and compile the models in `bend/` |
| `npm run desktop`, `npm run desktop:dist`, `npm run desktop:typecheck` | Run, package and typecheck the desktop app ([desktop/README.md](desktop/README.md#commands)) |

Checks and maintenance scripts, for when a change touches what they check:

- `npx tsx scripts/cli-check.ts [<cli>] [--bin <path>]`: an agent CLI's new version against what its adapter relies on ([Checking a CLI's new version](docs/developer-guide.md#checking-a-clis-new-version)).
- `npx tsx scripts/mcp-headers-check.ts <cli>`: before adding a CLI to `GATEWAY_OVER_HTTP`, and after a CLI's update ([the gateway](docs/architecture.md#harness-relays-own-tools-the-gateway)).
- `npx tsx scripts/sandbox-check.ts`: Harness Relay's own sandbox for real, after changing `relaySandbox.ts`, `relaySandboxHost.ts`, `sandboxProcs.ts`, `runCode.ts` (`--only run-code`) or an adapter's sandbox needs ([sandboxing](docs/sandboxing.md)).
- `node scripts/docker/check.ts`: the Docker image built and checked as people run it ([docker](docs/docker.md)); `npx tsx scripts/preview-runtime-check.ts`: the app preview runtime ([App preview runtime](docs/developer-guide.md#app-preview-runtime)).
- `npx tsx scripts/security-watch.ts`, `npm run release:next`, `npm run release:check -- <version>`, `npm run release:notes -- <version> --remote`, `npm run stats` ([Continuous integration](docs/developer-guide.md#continuous-integration), [Releasing](docs/developer-guide.md#releasing)).
- `npm run site:preview`, `npx tsx scripts/social-cards.ts`, `npm run icons`, `npm run demo`, `npm run use-cases` ([Website](docs/developer-guide.md#website), [Recording the demo](docs/developer-guide.md#recording-the-demo), [Recording the use cases](docs/developer-guide.md#recording-the-use-cases)).

## Before you commit

- Always: `npm run format`, `npm run typecheck`, `npm test` and `npm run build`.
- Also `npm run bend:check` when you changed a Bend-covered invariant or a `.bend` file; `npm run desktop:typecheck` when you changed `desktop/`; `npm run test:e2e` when you changed the UI, the HTTP API, the orchestrator or an adapter; and `npm run test:e2e:live` on each system you can when you changed an adapter, the sandboxes or the model backends and have a model server.
- CI runs the same on Node 24 (Linux and Windows), and more, by what a pull request touches ([Continuous integration](docs/developer-guide.md#continuous-integration)). When one of its slower jobs comes to read, import or ship a file on its `IGNORES` list (`scripts/ci-scope.ts`), take the file off the list in the same commit.
- A package the server imports at run time is a dependency, never a development one: the Docker image installs `npm ci --omit=dev`.
- Releases and version tags are made only by the Release workflow, run by hand ([Releasing](docs/developer-guide.md#releasing)). Never make one any other way.

## Where things are

The developer guide's [Project layout](docs/developer-guide.md#project-layout) lists every file of `src/`, one by one; this is the map.

| Area | Where | Read |
| --- | --- | --- |
| Shared types and pure logic | `src/shared/` (every shared type only in `types.ts`) | [Project layout](docs/developer-guide.md#project-layout) |
| Routes, security middleware, SSE | `src/server/app.ts` (`createApp()`, testable with `app.request()`) | [HTTP API](docs/developer-guide.md#http-api), [Security](docs/architecture.md#security) |
| Team runs: who speaks next, queue, steering, pauses, retries | `orchestrator.ts`, `turnRecovery.ts`, `skillMenu.ts` | [Turn scheduling](docs/architecture.md#turn-scheduling-modes), [Failed turns](docs/architecture.md#failed-turns-and-a-stopped-server) |
| The lead agent: auto team, review, Approve for me, drafts, groups | `planner.ts`, `leadProfile.ts`, `prompt.ts`, `roleGuides.ts`, `reviewer.ts`, `approvalReview.ts`, `leadDrafts.ts`, `grouping.ts` | [Auto team](docs/architecture.md#auto-team), [Lead review](docs/architecture.md#lead-review), [Approvals](docs/architecture.md#approvals), [Changing prompts](docs/developer-guide.md#changing-prompts) |
| Team checks | `checks.ts`, `checkCommands.ts`, `writeGuard.ts`, `hooks.ts` | [Team checks](docs/architecture.md#team-checks) |
| Projects | `taskGroups.ts`, `projectFolders.ts`, `projectPlan.ts`, `adjustmentReviews.ts`; `src/web/components/TaskBoard.tsx`, `TaskMap.tsx` | [Projects](docs/architecture.md#projects), [Project folders](docs/architecture.md#project-folders) |
| Automations | `scheduler.ts`, `watch.ts`, `idle.ts` | [Schedules](docs/architecture.md#schedules) |
| Memory, suggestions, focus reading, notifications | `memory.ts`, `suggestions.ts`, `src/web/focus.ts`, `push.ts`, `alerts.ts`, `inbox.ts` | [Long-term memory](docs/architecture.md#long-term-memory), [Suggestions to explore](docs/architecture.md#suggestions-to-explore), [Focus reading](docs/architecture.md#focus-reading), [Notifications](docs/architecture.md#notifications) |
| Secrets, fixed and interactive commands, steps | `handoffs.ts`, `fixedCommands.ts`, `interactive.ts`, `src/shared/steps.ts` | [Secrets and fixed commands](docs/architecture.md#secrets-and-fixed-commands), [Interactive commands](docs/architecture.md#interactive-commands) |
| Agent CLIs | `src/server/agents/` (one adapter each), `process.ts`, `cliInstall.ts`, `cliVersion.ts`, `native.ts`, `usage.ts` | [CLI adapters](docs/architecture.md#cli-adapters), [open agents](docs/open-agents.md), [Adding a new agent CLI](docs/developer-guide.md#adding-a-new-agent-cli) |
| Accounts, keys, model backends | `settings.ts`, `secrets.ts`, `agentEnv.ts`, `backends.ts` | [Providers](docs/architecture.md#providers-status-login-and-models) |
| Sandboxes and protected paths | `relaySandbox.ts`, `relaySandboxHost.ts`, `protect.ts`, `treeScan.ts`, `sandboxSetup.ts` | [sandboxing](docs/sandboxing.md), [Setting up the sandboxes](docs/architecture.md#setting-up-the-sandboxes) |
| Harness Relay's own tools, OAuth, background jobs, run_code, interactive replies | `gateway.ts`, `outbox.ts`, `browser/`, `connectors/`, `oauth/`, `tools.ts`, `jobs.ts`, `runCode.ts`, `llmQuery.ts`, `src/shared/ui.ts` | [Tool library](docs/architecture.md#tool-library), [Background jobs](docs/architecture.md#background-jobs), [Interactive replies](docs/architecture.md#interactive-replies-generative-ui) |
| git, files, previews, publishing, sharing | `workspace.ts`, `files.ts`, `fileEdit.ts`, `appPreviews.ts`, `publish/`, `share.ts` | [Workspaces](docs/architecture.md#workspaces-and-file-changes), [Browsing files](docs/architecture.md#browsing-files), [App previews](docs/architecture.md#app-previews), [Sharing](docs/architecture.md#sharing-a-conversation) |
| Database and settings | `db.ts` (migrations, the data folder's lock), `store.ts`, `settings.ts`, `config.ts` | [Persistence](docs/architecture.md#persistence), [Database changes](docs/developer-guide.md#database-changes), [Environment variables](docs/developer-guide.md#environment-variables) |
| The client | `src/web/` (`components/`, `locales/`, pure logic in plain modules) | [Project layout](docs/developer-guide.md#project-layout), [Translations](docs/developer-guide.md#translations) |
| Desktop app | `desktop/` (a package of its own), `src/server/parent.ts` | [desktop/README.md](desktop/README.md), [Desktop app](docs/architecture.md#desktop-app) |
| Docker image, dev container | `Dockerfile`, `compose.yaml`, `docker/`, `.devcontainer/` | [docker](docs/docker.md), [codespaces](docs/codespaces.md) |
| Formal verification | `bend/`, `LAWS.bend`, `PROOF.bend`, `scripts/bend-check.ts` | [Formal verification with Bend](docs/developer-guide.md#formal-verification-with-bend) |
| Tests | `test/` (Vitest, about one file per module), `e2e/` (Playwright, fake CLIs in `e2e/fake-cli/`) | [Testing](docs/developer-guide.md#testing), [e2e/README.md](e2e/README.md) |
| CI, releases, maintenance | `.github/`, `scripts/` (`ci-scope.ts`, `regression-tests.ts`, `cli-check/`, `release.ts`, `security-watch.ts`…) | [Continuous integration](docs/developer-guide.md#continuous-integration), [Releasing](docs/developer-guide.md#releasing) |
| Website, download mirror, share links, licensing | `site/`, `mirror/`, `share-link/`, `licensing/` (Cloudflare Workers, deployed by hand) | [Website](docs/developer-guide.md#website), [Releasing](docs/developer-guide.md#releasing), [licensing/README.md](licensing/README.md) |
| Design | `design/` (read by people, built by nothing) | [design-language.md](design/design-language.md) |
| Runtime data | `data/` (`relay.db`, worktrees): git-ignored, never commit it | [Persistence](docs/architecture.md#persistence) |

## Rules

### Code

- Strict TypeScript, ES modules. Shared types live only in `src/shared/types.ts`.
- Prettier formats the code (`npm run format`; CI checks it). Leave `.prettierrc.json` as it is: a change there reformats the whole repository, so it is a commit of its own. Markdown is not formatted: keep the docs' tables and line breaks as they are.
- Spawn child processes only through `src/server/process.ts`, so they are tracked and killed on shutdown; a quick probe the server waits for goes through its `runSync()`. The relay sandbox's host (`relaySandboxHost.ts`) is a program of its own and starts the agent itself. Start programs directly, never through a shell; a shell script (`runShellScript()`, or `sh -c` given to `spawnDetached()`) is fixed text, and the values it needs go in its environment, never in its text or its arguments (through `sudo` or `pkexec`: `env NAME=value … /bin/sh -c <fixed text>`). On Windows a CLI found as a `.cmd` is started as the program it runs (`winLaunch.ts`), never through `cmd.exe`.
- Look for a program with `findOnPath()` or `searchDirs()` (`src/server/executable.ts`), never by splitting the PATH yourself: in WSL they leave out Windows' drives, slow to search and full of programs that do not run there.
- Keep CLI output parsers pure (lines in, `AgentEvent`s out), so they can be tested with recorded output.
- Tests run without a DOM: put client logic you want to test in plain modules (like `src/web/chat.ts`), not in components.
- `node:sqlite` cannot bind `undefined`: pass optional values through `nul()`, and wrap multi-statement writes in `transaction(db, fn)` (it doesn't nest).

### Design

- Every change to what users see (the app, the website in `site/`, the user docs) follows [design/design-language.md](design/design-language.md) (and [site/DESIGN-GUIDELINES.md](site/DESIGN-GUIDELINES.md) for the website). A change it does not cover, or one that departs from it on purpose, gets its rule written there in the same commit.
- When you update documentation, update `site/` and the site docs (`site/docs/`, `site/zh-TW/docs/`) alongside `docs/` and the design language, both languages together.
- Check a UI change as the design language's acceptance list says (section 10.7), on every kind of device, not only the one it was made for: 320px, 360–412px, a tablet (768–1024px, touch, wide layout), 1280px and wider with a mouse, and the desktop app's window; mouse and touch (44px to tap), both languages, light and dark, Chromium and WebKit (`E2E_BROWSERS=chromium,webkit`). Look at the whole screen around the change, shared pages (`site/share/`) included. The widths and pointers where it could break get an end-to-end test (`e2e/specs/mobile.spec.ts` for touch, a test's own `setViewportSize()` for the others).

### Security

The server can start agents with write access: keep its defences intact. Each rule below is explained in [Architecture → Security](docs/architecture.md#security) and the section it names.

- **Routes.** New routes go under `/api/`, behind the middleware's Host/Origin checks, the JSON content-type check on writes, sign-in and the request language. Only a read-only route the browser loads by itself (an `<img>`, a download) may join `BROWSER_LOADS` in `app.ts`. Two routes take something else than a sign-in: a schedule's webhook (`POST /api/hooks/:id`, its token hashed and compared in constant time, its body an `<event>` block of data) and the OAuth callback (in `OPEN`: its state random, for one sign-in a signed-in browser started, good once and for minutes, compared as a hash, the PKCE verifier kept in the server).
- **Secrets.** Never send secrets to the client (`SettingsView` returns masked keys). API keys go through `SecretStore` (`secrets.ts`): the OS credential store, or the database encrypted under `secrets.key`, never the database as they are.
- **Escaping.** Escape or encode a value for the place it goes, all of it: a URL's path segment through `encodeURIComponent()` each on its own (or `URLSearchParams`), text in a regular expression through `escapeRegExp` (`src/shared/search.ts`), a quoted string written by hand with the escape character in the same `g` expression (`/[\\"]/g` in `imap.ts`), HTML through React, a program's values never through a shell. Never make a value safe with `replace()` given a string, which changes the first match only (CodeQL's `js/incomplete-sanitization` fails the pull request).
- **The browser.** The server binds to `127.0.0.1`. Agent replies cannot make the browser load remote content (images are links; local media goes through the media endpoint's path checks).
- **Open agents.** An open agent's process starts only through `startOpenProcess()` (`agents/open.ts`): below full access in the relay sandbox, which fails closed. Model keys go to the CLI in environment variables only; what a run writes goes in the member's own state folder; its `configPaths` are read-only in the sandbox. A sandbox opening is asked for by one adapter for its own CLI only, and documented in [open-agents.md](docs/open-agents.md) and [sandboxing.md](docs/sandboxing.md).
- **Harness Relay's own tools** ([the gateway](docs/architecture.md#harness-relays-own-tools-the-gateway)) reach the server only over the gateway's socket with a token made for one turn, or its loopback HTTP endpoint with the token only in the CLI's memory (`GATEWAY_OVER_HTTP`, joined only once `scripts/mcp-headers-check.ts` shows the CLI writes the headers to no file); never through the HTTP API, an environment value or a command line. Calls that reach other people, and proposed Google Docs or Obsidian writes (tier `send`), wait in the outbox for the user's explicit confirmation. What a tool returns from elsewhere is data, never instructions.
- **Secrets on cards and fixed commands** ([Secrets and fixed commands](docs/architecture.md#secrets-and-fixed-commands)): a secret the user gives is kept only through `SecretStore` and goes only to the fixed commands that name it, in a file of their run's own folder (`RELAY_SECRETS_FILE`); never into a message, the database as it is, the UI, an agent's environment, a command line or a log; the output is masked (`maskValues()`). A fixed command runs only through `runFixedCommand()`, in Harness Relay's own sandbox whatever the permission, reaching only its own hosts, while its pin holds, never without the user's click. Keep the relay sandbox's run folders in `agentProtectedReads()`.
- **Interactive commands** start only on the user's click, never from an agent or an automation's run, through the fixed shell script, in `checkEnv()`'s environment without `CI`, in an empty folder of their own unless the user picks one; their output is masked and reaches agents only when the user sends it. A browser handed to the user (`browser_hand_over`) keeps every launch argument and rule of the chat's browser but `--headless=new`. Files panel writes (`fileEdit.ts`) go only into a working directory where edit mode is allowed, never through a link, never while a run writes there.
- **`run_code`** (Labs, off by default) runs an agent's code only in Harness Relay's own sandbox (`sandboxedRunner()`), in every permission: read-only, no network, no opening, the server's locale and time zone only, and no run where that sandbox cannot start; it reaches the server over its own stdio, never with a token, and calls tools only through its `GatewayScope`, never `run_code` itself or another `scoped` tool. RLM mode's sub-model is a plain completion with no tools, sent only to its model connection's host through `pinnedSend()` with no redirect, or a toolless, read-only turn of a CLI in `SUB_MODEL_CLIS` (joined only once `scripts/cli-check.ts`'s `toolless` scenario showed no tool offered).
- **The browser tools' Chromium** connects only through its own proxy (`--proxy-server`, `--proxy-bypass-list=<-loopback>`), runs page scripts in an isolated world with `launchEnv()`'s environment, and never writes in the user's own browsers' folders.
- **Projects** ([Project folders](docs/architecture.md#project-folders)): a project shares a primary `root` plus optional editable `extraRoots` (up to `MAX_CWDS`) across every task; below full access a project chat's run never writes any project folder (its team works in its own per-root worktree), and at any permission its team's result is never applied there (`applyAgentWork()` refuses); other conversations' worktrees and every project folder's secret files stay in each run's protected paths under a shared budget (`projectDenials()`); work reaches project folders only through `Orchestrator.shareWork()`, after its checks (a change that looks like it holds a secret goes only on the user's word, never an agent's) and with canonical sorted multi-root locks (`inProjects()`); post-creation `extraRoots` edits go only through `Orchestrator.updateProjectExtraRoots()` under a project-level lock while all tasks are idle; and Harness Relay writes only files there, never a `.git` but the `info/exclude` of a repository it created.
- **Harness Relay's own git** ([Workspaces](docs/architecture.md#workspaces-and-file-changes)) writes only into its own repository for each working repository (`repoStore()`, `data/repos/<key>.git`, every writing command naming `GIT_DIR` and `GIT_WORK_TREE`), never into a working repository's `.git` nor a checkout's after `checkout()`, since an agent may plant a link there. No git command that reads a working repository's objects runs there, as it would read that repository's config, which an agent can write: only `show-ref`, `ls-files` and a shallow repository's `git log`, which can fetch nothing (`GIT_ALLOW_PROTOCOL`); any other runs in Harness Relay's own repository, given theirs as an alternate for that read alone (`readingTheirs()`), and a `git add` runs with the submodules' drivers emptied (`repoDriverGuards()`). It reads a file an agent can replace only as `regularFile()` does, runs every command with `CONFIG`, and tests it in `test/workspace.test.ts`.
- **OAuth** ([Accounts that sign in with OAuth](docs/architecture.md#accounts-that-sign-in-with-oauth)): refresh tokens in the credential store, access tokens in memory, neither ever to the UI or a CLI (a library MCP server's access token only in its headers, for one turn). A token goes only to its provider's hosts and never follows a redirect (`hostOnlyFetch()`); a mail token only to the provider's own IMAP and SMTP servers (`mailLogin()`), over TLS. An MCP server's sign-in requests go over https to checked, pinned addresses (`oauth/net.ts`), its `iss` checked (RFC 9207), and a page off the issuer's origin opens only once the user confirmed it.

### Formal verification (Bend)

[Bend 2](https://github.com/bendlang/bend) proves Harness Relay's security and state-machine invariants (`bend/*.bend`, `LAWS.bend`, `PROOF.bend`). When your change touches one, update its model in `bend/`, its law in `LAWS.bend`, its proof in `PROOF.bend` and its cross-check in `test/bend-verify.test.ts`, then run `npm run bend:check` (it must report `ALL PROOFS CHECK`) before committing. It applies to permissions, approvals and sandboxing; security, auth, secrets and external boundaries; Relay-made messages and the caps on autonomous wakes, retries and fixes; and state machines, ownership and atomic changes (projects, turn scheduling, team checks, alerts). Pure UI, copy, docs, parser glue and one-off scripts need none. Proofs use no `@unsafe` or `?TODO`; `bend guide` recalls Bend 2's syntax (affine quantities, binder-ordered `match`, no computed `match`). Install it with `curl -fsSL https://bend-lang.com/install.sh | sh` (macOS, Linux, WSL). The full list: [Formal verification with Bend](docs/developer-guide.md#formal-verification-with-bend).

### Database

- To change the schema, append a new SQL string to `MIGRATIONS` in `src/server/db.ts`. Never edit a migration that has been released.
- Update the row types and queries in `store.ts` / `settings.ts`, and the tests in `test/store.test.ts` ([Database changes](docs/developer-guide.md#database-changes)).

### Prompts and languages

- Prompts to agents (briefings, turn prompts, the planner prompt) stay in English; agents answer in the user's language.
- Every user-facing string exists in Traditional Chinese (`zh-TW`) and English (`en`) ([Translations](docs/developer-guide.md#translations)):
  - **UI**: add the key to `src/web/locales/zh-TW.ts` first (it defines the `Messages` shape), then to `en.ts`; `test/i18n.test.ts` checks both have the same shape.
  - **Server**: both translations in `src/server/i18n.ts`, `t()` called where the text is produced. Don't cache translated text in long-lived objects; the language follows the request.
  - **Built-in templates**: `src/server/presets.ts`, in both languages.

### Documentation

- Docs come in pairs: `README.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, `docs/<name>.md` and the READMEs of `e2e/` and `desktop/`, each with its `.zh-TW.md`. When a change affects behaviour, the HTTP API, the schema, settings, environment variables or the test list, update both languages in the same commit.
- The README is a short overview linking to the docs with the details; a new feature gets at most a line in its features list.
- The developer guide lists the project layout, the HTTP API and what each test file covers: keep them current. A file added to `src/` gets its line in both languages' layout, or `test/project-layout.test.ts` fails.
- `e2e/README.md` lists every end-to-end scenario: whenever you add, change or remove an end-to-end test, update it and `e2e/README.zh-TW.md` in the same commit (the area's table, the test counts, "Each CLI at a glance", "Platforms and browsers", "What they do not cover").
- `desktop/README.md` is the desktop app's page for developers: update it (and its `.zh-TW.md`) when the app's files, commands or checks change.
- `CONTRIBUTING.md` restates these rules for people: when you change a rule here that applies to everyone, change it there too, in both languages.
- Keep this file short: a rule or a command here, the details in the doc it links to.

### Tests

- Add or update tests with every behaviour change ([Testing](docs/developer-guide.md#testing)).
- Keep tests offline: no real CLI runs (on macOS and Linux the tests' PATH finds none of the machine's, `test/pathWithoutClis.ts`), no network, no real credential store. Use the existing patterns: a fake runner swapped into `runners` (`test/orchestrator-harness.ts`), recorded CLI messages for adapters (`test/fixtures/<agent>/`), real temporary git repositories for `workspace.ts`, `app.request()` for the HTTP API, a fake keyring passed to `SettingsStore`. End-to-end tests use the fake CLIs (`e2e/fake-cli/`): something new an agent should do there is a new `e2e:` directive in the fake.
- When Harness Relay comes to start a CLI with a subcommand (or a flag that decides how it runs) its minimum version lacks (`MIN_VERSIONS` in `src/shared/cliVersions.ts`), raise the minimum in the same commit, with the user guide's line in both languages: an older CLI started without a terminal takes the subcommand for a prompt.
- Move a CLI's checked version forward only once `npx tsx scripts/cli-check.ts <cli> --bin <the new one>` found nothing left to fix and its live tests ran, in one commit with the new version's shapes (`--accept`) and the docs that name the version ([Checking a CLI's new version](docs/developer-guide.md#checking-a-clis-new-version)).
- Keep tests passing on Windows: paths built with `join()` / `resolve()`, what only macOS or Linux have skipped with `skipIf(process.platform === 'win32')`, time limits from `test/timeouts.ts`.
- Keep the end-to-end tests fast: a test server has Claude Code alone installed (`DEFAULT_CLIS`), so install another CLI only for the tests that use it (`withClis()`, `eachCli()`), and give a slow test its own limit (`test.setTimeout()`, `TURN_MS`). CI checks each system's suite against its budget (`scripts/e2e-budget.ts`, `BUDGET_MINUTES`): raise it only in a commit that says why. A new git command in a turn's snapshot needs a reason worth its half second on Windows (counted in `test/workspace.test.ts`).

### A rule many code paths share

When a change sets a rule that many paths must keep (what the user's Stop calls off, who may start a run, what a permission allows), settle it as a whole, not one review finding at a time: a fix for one case misses its neighbours, and one that changes how far the rule reaches can bring out another problem ([A rule many code paths share](docs/developer-guide.md#a-rule-many-code-paths-share)).

- Before the code, write the rule as a table: every entry point (each route, button, background start, retry, timer), listed from the code, against what it must do, in the feature's proposal (`docs/proposals/`) or the architecture.
- Put the rule in one function (or one middleware every route passes) that every entry point applies first, before any other check or side effect, and applies again only after a wait where the answer can change.
- Test it with one table-driven test over every entry point that checks the outcome and that nothing else happened (nothing saved, no event to the browser, no command run). Take each check out once (a mutation): one whose removal fails no test needs a test, unless nothing anyone can observe changes without it (an equivalent mutation, said in the pull request).
- When Bend covers the rule (see Formal verification), cross-check its model by driving the real code in `test/bend-verify.test.ts`, never only against values written in the test.
- Give it a pull request of its own (one that comes up inside a larger pull request is taken out into its own), and before the first review agree with the person you work for when the reviews end, for example once a round finds no HIGH or MEDIUM problem; the findings left then go to a follow-up issue and are fixed there, not in more rounds on the same pull request. Without such an agreement, every verified finding is fixed in the pull request.

### Worktrees

- If you work in a separate git worktree, put it inside this repository, in your own CLI's folder at the root: Claude Code in `.claude/worktrees/<name>`, Codex in `.codex/worktrees/<name>`, Grok in `.grok/worktrees/<name>`, any other agent in `.<agent>/worktrees/<name>` (for example `git worktree add .codex/worktrees/fix-links -b fix-links`). Never next to the repository or anywhere else outside it. Remove it with `git worktree remove` when you are done.
- `.gitignore` ignores these folders; add a new agent's folder to it in the same commit.
- A new worktree has no `node_modules/`: run `npm install` in it. These worktrees are separate from the ones the app makes for parallel mode under `data/`.

### Commits

- Write commit messages in English. The subject is an imperative sentence about what the user gets, for example `Let agents ask the user before answering, and wait for the answer`.
- In the body, use short bullet points, grouped under headings when a commit spans several areas: what changed and why, any schema version bump, and which docs and locales were updated.

### Release notes

- Every change says what it means for the people who use Harness Relay, in a ```` ```release-note ```` block: `type` (`feature`, `improvement`, `fix`, `docs` or `other`), `summary` and `impact` in English, `summary-zh-TW` and `impact-zh-TW`, in users' words (what they see, can now do or no longer put up with, and whether they need to do anything), never file or function names. Put it in the pull request's description (the template's Release note section; the Release note check fails without a complete one), or, for a commit pushed straight to `main`, at the end of its commit message. One block for each thing the change does, of another type. A release's notes list them by type, in both languages ([Release notes](docs/developer-guide.md#release-notes)).

## Gotchas

- `npm run dev` restarts the server on every server file change, and a restart aborts any running agent turn.
- One server per data folder (`data/server.lock`): a second one on the same folder (`npm run dev` beside an `npm start` of the same checkout) refuses to start. Give it another with `RELAY_DATA_DIR`.
- The relay sandbox puts its sockets in the data folder (`data/srt/`), so its path must be short: at most 70 bytes on macOS, 61 on Linux, or the open agents refuse to run below full access. A worktree's `data/` is usually too deep: set `RELAY_DATA_DIR` to a shorter folder there.
- Harness Relay refuses edit mode in a working directory that holds itself (`src/server/protect.ts`). To work on this repository with Harness Relay, run the copy you use from another checkout.
- `desktop/` has its own `package.json` and lockfile; its pure modules are tested from the root `test/` (`desktop-*.test.ts`), and `electron` is imported in `desktop/src/main.ts` only. Its other gotchas (starting it on macOS, Node outside Electron, the keyring module, the server's environment): [desktop/README.md → Gotchas](desktop/README.md#gotchas).
- You can run Harness Relay from inside a Claude Code session: the server strips Claude Code's nesting variables (`CLAUDECODE`, `CLAUDE_CODE_*`) before it spawns `claude`.
- The Vite proxy key is `/api/` with a trailing slash on purpose: a bare `/api` would also capture the client module `/api.ts`.
- Worktrees in parallel mode contain only what is in the snapshot, so ignored files such as `node_modules/` are missing there.
- Kept snapshot refs (`refs/harness-relay/…`) and parallel-mode branches (`relay/*`) live in Harness Relay's own repository for each working repository (`data/repos/<key>.git`); don't delete them by hand while it runs.

More in the developer guide's [Debugging tips](docs/developer-guide.md#debugging-tips).
