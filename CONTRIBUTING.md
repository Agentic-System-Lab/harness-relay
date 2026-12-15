**English** | [繁體中文](CONTRIBUTING.zh-TW.md)

# Contributing to Harness Relay

Thanks for helping. Bug reports, ideas, fixes, documentation and translations are all welcome. This page explains how to report a problem, how to set up the project, and what a change needs before it can be merged.

For how the code works, read [Architecture](docs/architecture.md) and the [developer guide](docs/developer-guide.md). Coding agents follow [AGENTS.md](AGENTS.md), which states the same rules in short form.

Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## Reporting a bug

Open an issue with the **Bug report** form. It asks for:

- what you did, what you expected and what happened instead;
- how you run Harness Relay (the desktop app, `npm start` or `npm run dev`);
- your operating system, Node.js version (`node --version`) and Harness Relay version (the desktop app's under **Settings → Advanced → Version**, or the commit, `git rev-parse --short HEAD`);
- the agent CLIs involved and their versions (`claude --version`, `codex --version`, `grok --version`, `cursor-agent --version`, `agy --version`, `copilot --version`, `muse --version`, `opencode --version`…), and for an open-source agent the kind of model backend (an API or your own endpoint, and which server);
- the conversation's mode (roundtable, parallel or relay), permission (read-only, edit or full access), and whether the lead agent's team is used without asking;
- the error shown on the message (it includes the end of the CLI's stderr) and the server's output around that time (the `[server]` lines with `npm run dev`; in the desktop app, **Show log** in its menu).

In the app, **Report a problem** (the speech-bubble icon at the right end of the Settings row) sends a report by email instead, with the version and system details filled in.

Before you paste logs or screenshots, remove API keys, tokens and anything from your projects you don't want public. Don't attach `data/relay.db` or `data/secrets.key`: the database holds your conversations, the key your push notifications are signed with and, on a system without an OS credential store, your API keys, encrypted with the key in `secrets.key`.

## Reporting a security problem

The server can start agents with write access to your files, so security problems matter. Please don't post the details in a public issue. Report it privately with GitHub's **[Report a vulnerability](https://github.com/Agentic-System-Lab/harness-relay/security/advisories/new)**. [SECURITY.md](SECURITY.md) says what to include, what counts as a vulnerability and what happens next, and [Architecture → Security](docs/architecture.md#security) describes the defences already in place.

## Suggesting a feature

Open an issue with the **Feature request** form, and describe the problem you want solved before you describe a solution. For anything larger than a small fix (a new mode, a new agent CLI, a schema change, a new setting), please discuss it in an issue before you write the code, so that the work fits the design.

Adding a coding agent? Follow [Adding a coding agent](docs/adding-a-coding-agent.md): the procedure Grok, Cursor, the open agents, Antigravity, Copilot and Muse Code went through, from installing the CLI apart from your own setup and finding out how it really behaves, to recording it, checking it on macOS, Linux and Windows, and documenting it.

## Setting up

You need Node.js **24.11 or later** (Node 24 LTS; with nvm, `nvm install` and `nvm use` take it from `.nvmrc`). The agent CLIs (`claude`, `codex`, `grok`, `cursor-agent`, `agy`, `copilot`, `muse`, and the open-source `opencode`, `goose`, `cline`, `openhands`, `pi`) are only needed to try the app by hand; the tests never run them, and never start a real sandbox (`scripts/sandbox-check.ts` does that, by hand).

```bash
git clone https://github.com/Agentic-System-Lab/harness-relay.git
cd harness-relay
npm install
npm run dev        # API on :8789 (restarts on changes) + UI on http://localhost:5173, or the next free ports
```

Working on the desktop app (`desktop/`)? Run `npm install --prefix desktop` once, then `npm run desktop` to build it and run it; the [developer guide](docs/developer-guide.md#the-desktop-app) explains how it works.

`npm run dev` restarts the server whenever a server file changes, and a restart aborts any agent turn that is running. Runtime data goes to `data/` (git-ignored); set `RELAY_DATA_DIR` to keep a test setup apart from your own conversations. The [developer guide](docs/developer-guide.md#running) lists the other environment variables. Harness Relay refuses edit mode in a working directory that holds itself, so to work on this repository with Harness Relay, run the copy you use from another checkout.

## Making a change

Fork the repository (or create a branch if you have write access), branch off `main`, and keep each pull request to one change. The rules below are the ones reviews check most often.

### Code

- Strict TypeScript with ES modules. Shared types live only in `src/shared/types.ts`.
- [Prettier](https://prettier.io) formats the code: run `npm run format` before you commit (your editor's Prettier extension uses the same settings, `.prettierrc.json`). It leaves the docs alone (`.prettierignore`). Don't change its settings in a pull request about something else: that reformats the whole repository.
- Start child processes only through `src/server/process.ts`, so they are tracked and stopped on shutdown; a quick probe the server waits for (`lsof`, `ps`, `chflags`) goes through its `runSync()`, which kills it after its timeout. The relay sandbox's host (`relaySandboxHost.ts`) is a program of its own and starts the agent itself. Start programs directly, never through a shell; a shell script (`runShellScript()`, or `sh -c` given to `spawnDetached()`) is fixed text, and the values it needs (paths, names, settings) go in its environment, never in its text or its arguments. A program that gives what it runs an environment of its own (`sudo`, `pkexec`) runs `env NAME=value … /bin/sh -c <fixed text>`, the values Harness Relay's own (`sandboxSetup.ts`). On Windows a CLI found as a `.cmd` (npm's shims, Cursor's and Muse Code's launchers) is started as the program it runs (`src/server/winLaunch.ts`), never through `cmd.exe`.
- Look for a program with `findOnPath()`, or go through a PATH's folders with `searchDirs()` (`src/server/executable.ts`), never by splitting the PATH yourself: in WSL they leave out the folders on Windows' drives, which WSL appends to the PATH, where each look is slow and finds Windows' programs, which do not run there.
- Keep CLI output parsers pure (lines in, `AgentEvent`s out) so they can be tested with recorded output.
- Tests run in Node without a DOM. Put client logic you want to test in plain modules (like `src/web/chat.ts`), not inside components.
- In the desktop app, only `desktop/src/main.ts` imports `electron`. Put the rest in modules without it (like `desktop/src/lifecycle.ts`), which the root `test/` tests like the other code.
- `node:sqlite` cannot bind `undefined`: pass optional values through `nul()`, and wrap writes of several statements in `transaction(db, fn)`.

### Security

- New routes go under `/api/`, so they get the Host/Origin checks, the JSON content-type check on writes, sign-in and the request language. Don't weaken these checks. Only a read-only route the browser loads by itself (an image, a download link) may take the cookie without the key (`BROWSER_LOADS` in `src/server/app.ts`).
- Escape or encode every value for the place it goes, all of it, with what is made for that place: a URL's path segment or query value with `encodeURIComponent()` (each segment on its own), text in a regular expression with a `g` expression over every special character (`/[.*+?^${}()|[\]\\]/g`), a quoted string with its escape character escaped too. Never with `replace()` given a string, which changes the first match only: CodeQL reports it ("Incomplete string escaping or encoding") and the pull request's CodeQL check fails.
- Never send secrets to the client. API keys belong in the OS credential store (`src/server/secrets.ts`), never in the database as they are: without a credential store they go to the database encrypted (`openSecretStore()`), through the same `SecretStore`.
- The server binds to `127.0.0.1`, and agent replies must not make the browser load remote content (images are shown as links; local media goes through the media endpoint's path checks).
- An open-source agent's process starts only through `startOpenProcess()` (`src/server/agents/open.ts`), which puts it in Harness Relay's own sandbox below full access and fails closed. Model keys reach the CLI in environment variables (only the run's own backend's), never in the config files its adapter writes, and everything a run writes goes in the conversation member's own state folder (`home(root, state)`). A sandbox opening is asked for by one adapter for its own CLI only, and documented in [docs/open-agents.md](docs/open-agents.md) and [docs/sandboxing.md](docs/sandboxing.md).
- Harness Relay's own tools (`src/server/gateway.ts`) reach the server only over the gateway's socket, with a token for one turn kept in a file under `data/tmp`, or over its loopback HTTP endpoint, with the token only in the CLI's memory (a CLI gets it so only once `scripts/mcp-headers-check.ts` shows it writes the token to no file), never through the HTTP API. Their credentials stay on the server. Put outgoing messages and invitations, Google Docs writes and Obsidian note writes in the outbox. Show the destination and proposed content, and perform the action only after the user confirms that preview. Two routes take a proof of their own instead of a browser's sign-in: a schedule's webhook, its token (kept hashed), and the OAuth callback (`POST /api/oauth/callback`), the state of a sign-in a signed-in browser started (once, within minutes, compared by hash).
- A secret the user gives on an agent's card is kept only in the credential store and goes only to the fixed commands that name it, in a file of their run's own folder: never into a message, the database as it is, the UI, an agent's environment, a command line or a log. A fixed command runs only in Harness Relay's own sandbox, reaching only its own hosts, only while the code in its folder is as the user saved or approved it, and only when the user clicks; its output is masked before it goes anywhere.
- An interactive command starts only on the user's click on its card, never from an agent or an automation's run, with an environment of its own (never the server's), in an empty folder unless the user picks the working directory; its output reaches the agents only when the user sends it, with what was typed hidden masked. A browser handed to the user keeps every rule of the chat's browser and tells the agent only how it ended. The Files panel writes only into a conversation's working directories, never through a link, never while a run writes there.
- `run_code` (`src/server/runCode.ts`, only while Settings → Advanced → Labs has one of its modes on) runs an agent's code only in Harness Relay's own sandbox, in every permission: read-only, with no network and none of the server's environment. Its calls reach the server only over the runner's own stdin and stdout, never with a token, and each is decided by its tier as the turn's own call of that tool would be. In RLM mode, the server asks the sub-model itself (`src/server/llmQuery.ts`): a plain completion with no tools, sent only to its model connection's own host, the key never leaving the server; or through a CLI account (`src/server/cliSubModel.ts`), only Claude Code, Copilot or Muse Code, whose runs it gives no tool at all (`RunOptions.toolless`). The sub-model never gets tools, and a CLI joins that list only once its toolless run was seen to offer none (`scripts/cli-check.ts`'s `toolless` scenario).
- An OAuth account's refresh token lives in the credential store and its access tokens in memory only; tokens go only to their provider's hosts (a token for mail only to its provider's own mail servers, over TLS or STARTTLS), never follow a redirect, and never reach the UI or a CLI. A tool library MCP server's own sign-in keeps its tokens the same way, and gives its access token to a CLI only in that server's headers for one turn, for the server's own host over https (plain http to this computer only); for a server elsewhere its requests reach only addresses on the internet, checked and pinned, and against a mix-up the redirect's `iss` is checked and a sign-in page off its authorization server's origin opens only once the user confirmed it.
- The browser tools' Chromium connects only through its own proxy (`src/server/browser/proxy.ts`), which checks the address each connection goes to: never start it without that proxy, nor let anything it loads reach the network another way. Its page scripts run in an isolated world, and it gets only the environment `launchEnv()` gives, never the server's; it writes nothing in the user's own browsers' folders (on Linux its config and cache folders are in its profile).
- A project's chats work in the project's folder, each team in its own worktree of it (`src/server/projectFolders.ts`): below full access, no run of theirs writes in the project's folder, and each run is kept from other conversations' worktrees and the project's files named as secrets (`projectDenials()`). A chat's work reaches the project's folder only through Harness Relay's share (`Orchestrator.shareWork()`), which refuses a change holding what looks like a secret (only the user, never an agent, can share past it), one while another conversation writes there, or one conflicting with the project's; Harness Relay writes only files in a project's folder and its chats' worktrees, never their `.git` but the `info/exclude` of a repository it created.
- Harness Relay's own git commands (`git()` in `src/server/workspace.ts`) run outside any sandbox, and an agent may write a working repository's `.git`: so Harness Relay writes nothing there. Its snapshots, the refs that keep them and the parallel worktrees' results go into a repository of its own in its data folder (`repoStore()`, `data/repos/`), which reads the working repository's objects; a parallel worktree or a check tree is a repository of its own for whoever works there, which Harness Relay makes and never writes again. Keep it that way, and test it in `test/workspace.test.ts`.

### Formal verification (Bend)

Harness Relay keeps [Bend 2](https://github.com/bendlang/bend) formal models (`bend/*.bend`), laws (`LAWS.bend`) and mechanical proofs (`PROOF.bend`) for security boundaries and state-machine invariants. Update them in the same pull request whenever your change adds or alters:

- **Permissions, approvals & sandboxing** — permission levels, Approve-for-me exclusion/review gates, `allowRules`, sandbox enforcement, protected folders, or worktree/path isolation;
- **Security, auth, secrets & path boundaries** — `/api/` Host/Origin/JSON/auth/`BROWSER_LOADS` rules, webhook/OAuth/push checks, fixed-command pins/secrets, secret redaction/scanning, or path/symlink/`.git` containment;
- **Autonomous caps & message provenance** — Relay-generated user messages (`scheduled`, `job`, `autoFix`, `taskWake`, `suggested`), `byUser` / `userMessages` checks, or consecutive wake/retry/auto-fix caps;
- **Multi-entity state machines & ownership invariants** — project opt-in/`confirmTask`/reorganize guards, user-vs-agent ownership (`task_purpose`, card `notes`, memory notes), atomic rollbacks / validate-before-side-effects, turn scheduling/steering/queue/pause/`[PASS]` rules, team check status lattices & config gates, or alert/publish transitions.

Bend is **not** required for pure UI styling/copy/translations, docs-only changes, CLI stream parser glue, or formatting changes with no security or state-machine invariant.

When Bend applies: update `bend/*.bend`, `LAWS.bend`, `PROOF.bend` (no `@unsafe` or `?TODO`), and runtime cross-checks in `test/bend-verify.test.ts`, then run `npm run bend:check` (`curl -fsSL https://bend-lang.com/install.sh | sh` installs Bend 2 on macOS/Linux/WSL; see [Formal verification (Bend)](docs/developer-guide.md#formal-verification-with-bend)).

### Database

To change the schema, append a new SQL string to `MIGRATIONS` in `src/server/db.ts`; never edit a migration that has been released. Then update the row types and queries in `store.ts` / `settings.ts` and the tests in `test/store.test.ts`.

### Languages

Harness Relay is bilingual: every user-facing string exists in Traditional Chinese (`zh-TW`) and English (`en`).

- **UI**: add the key to `src/web/locales/zh-TW.ts` first (it defines the `Messages` shape), then to `en.ts`.
- **Server messages**: add both translations to `src/server/i18n.ts` and call `t()` where the text is produced.
- **Built-in templates**: `src/server/presets.ts`, in both languages.
- **Prompts to agents** (briefings, turn prompts, the planner prompt) stay in English; agents answer in the user's language.

If you can only write one of the two languages, send the pull request anyway and say so; a maintainer will help with the other.

### Documentation

Docs come in pairs: `README.md` / `README.zh-TW.md`, `CONTRIBUTING.md` / `CONTRIBUTING.zh-TW.md`, `CODE_OF_CONDUCT.md` / `CODE_OF_CONDUCT.zh-TW.md`, `SECURITY.md` / `SECURITY.zh-TW.md`, `docs/<name>.md` / `docs/<name>.zh-TW.md`, and the READMEs of `e2e/` and `desktop/` (`README.md` / `README.zh-TW.md` in each). When a change affects behaviour, the HTTP API, the schema, settings, environment variables or the list of tests, update both languages in the same pull request. The developer guide lists every file of `src/`, every HTTP route and what each test file covers; keep those lists current (`test/project-layout.test.ts` fails when a file of `src/` is missing from its layout). The README is a short overview: each section sums up its topic and links to the doc with the details, so put the details in the docs (the user guide, architecture, sandboxing, the developer guide), and give a new feature at most a line in the README, with a link.

[`e2e/README.md`](e2e/README.md) lists every end-to-end scenario: when you add, change or remove an end-to-end test, update it and its Chinese copy in the same pull request. [`desktop/README.md`](desktop/README.md) is the desktop app's page for developers: update it (both languages) when the app's files, commands or checks change.

What users see, in the app, on the website and in the docs, follows one design language: [`design/design-language.md`](design/design-language.md) (in Chinese: its words, components and pages; open `design/preview/index.html` for its slides and mock-ups). Every UI change follows it, vertical centring included: read the parts your change touches first, write a rule there in the same pull request for anything it does not cover yet, and check the result as its acceptance list says (section 10.7), with mouse and touch, from a phone's width to a desktop's, in both languages. A UI change (a feature, a fix or a style) is checked on every kind of device before it is done, not only the one it was made for: a narrow phone (320px), a usual phone (360–412px), a tablet (768–1024px, by touch), a laptop and a desktop (1280px and wider, with a mouse), and the desktop app's window, in both languages, light and dark, in Chromium and Safari (WebKit). Look at the whole screen around the change: what shares its place keeps its spacing, nothing overlaps, wraps where it should not, overflows or scrolls sideways, and pinned or floating things cover nothing. Add an end-to-end test for the widths and pointers where it could break.

The website in `site/` has an English and a Chinese page. Read [`site/DESIGN-GUIDELINES.md`](site/DESIGN-GUIDELINES.md) before you change it, change both pages together, and preview them with `npm run site:preview`. Each page's structured data (JSON-LD) and `site/llms.txt` say what the page says, for search and answer engines: change them with its text (`test/site-structured-data.test.ts` checks them). The installers' file name endings in `site/assets/downloads.js` must stay in step with the names the Release workflow gives them: the download buttons and the desktop app's updates both find the installers by them. The same goes for `UPDATE_INSTALLERS`, the names of the copies the workflow publishes for the app's updates, in a repository of their own (`UPDATES_REPO`). The download mirror (`mirror/worker.ts`, a Cloudflare Worker the website's buttons use when `MIRROR` names it) finds the installers by those endings too: when they change, deploy it again (developer guide, "Releasing").

### Tests

Add or update tests with every change in behaviour. Tests stay offline: no real CLI runs (on macOS and Linux the tests find none of the CLIs you have installed), no network and no real credential store. Follow the existing patterns:

- a fake runner swapped into `runners` (`test/orchestrator-harness.ts`);
- recorded CLI messages for the adapters;
- real temporary git repositories for `workspace.ts`;
- `app.request()` for the HTTP API;
- a fake keyring passed to `SettingsStore`;
- for the end-to-end tests (`e2e/`), the fake CLIs in `e2e/fake-cli/`, which a message steers with `e2e:` directives (see [End-to-end tests](docs/developer-guide.md#end-to-end-tests)); each change to their scenarios also goes into [`e2e/README.md`](e2e/README.md), in both languages.

Keep the end-to-end tests fast, as every test starts a server, a browser and agents of its own: a test server has Claude Code alone installed, so install another CLI only for the tests that use it (`withClis()`), and give a test that needs more time its own limit (`test.setTimeout()`). On CI, each end-to-end job warns of the tests that passed past 70% of their limit, and the workflow's last check adds up each system's whole suite against its budget (`scripts/e2e-budget.ts`): over it, the check fails on Linux. Raise the budget only in a commit that says why (see [Their time](e2e/README.md#their-time)).

Tests also have to pass on Windows, where CI runs them too: build paths with `join()` and `resolve()` rather than writing them with `/`, skip what only macOS or Linux have with `skipIf(process.platform === 'win32')`, and take time limits from `test/timeouts.ts`. The [developer guide](docs/developer-guide.md#testing) says more.

For changes to modeled invariants, update the Bend 2 model in `bend/`, its law in `LAWS.bend`, its proof in `PROOF.bend`, and the corresponding TypeScript tests. Run `npm run bend:check` alongside the tests. See [Formal verification with Bend](docs/developer-guide.md#formal-verification-with-bend).

### A rule many code paths share

Some rules are kept by many code paths at once: what the user's Stop calls off, who may start a run, what a permission allows. When your change sets one, settle it as a whole rather than one review finding at a time:

- write the rule down first as a table of every entry point (each route, button, background start, retry, timer), listed from the code, and what it must do, in the feature's proposal (`docs/proposals/`) or the architecture;
- put it in one function (or one middleware every route passes) that every entry point applies first, before any other check or side effect;
- test it with one table-driven test over every entry point that also checks nothing else happened (nothing saved, no event to the browser, no command run), and take each check out once to see that a test fails without it;
- when Bend covers the rule, cross-check its model by driving the real code, not values written in the test;
- keep it in a pull request of its own, and agree with the maintainer, before the first review, when its reviews end: for example, once a review finds no serious (HIGH or MEDIUM) problem, the rest goes to a follow-up issue and is fixed there. Without such an agreement, every problem a review finds is fixed in the pull request.

The [developer guide](docs/developer-guide.md#a-rule-many-code-paths-share) says why, with an example.

## Before you open a pull request

Run the same checks as CI:

```bash
npm run format:check   # npm run format fixes what it finds
npm run typecheck
npm test
npm run build
npm run bend:check     # when you changed a Bend-covered invariant or *.bend file (macOS/Linux/WSL with Bend 2 installed)
```

If you changed the UI, the HTTP API, the orchestrator or an adapter, also run the end-to-end tests: `npm run test:e2e` (`npm run test:e2e:install` once first). If you changed an adapter, the sandboxes or the model backends and have a model server of your own, also run the live tests with the real CLIs on each system you can (`npm run test:e2e:live`; see the developer guide, "Live tests").

If you changed the desktop app, also run `npm run desktop:typecheck`, and try it with `npm run desktop`; for changes to its packaging, build the installer (`npm run desktop:dist`) and check it with `npx tsx desktop/scripts/check-package.ts`.

Releases are made by maintainers with the Release workflow only (**Actions → Release**, from `main`, today's date as the version): never tag a version by hand. See [Releasing](docs/developer-guide.md#releasing) in the developer guide.

[CI](.github/workflows/ci.yml) checks the formatting, and runs the typecheck, the tests and the build on Node 24 for every pull request and every push to `main`, on Linux and on Windows; on Linux with Bend 2 installed, so the Bend proofs and their cross-checks run there too. It also typechecks and builds the desktop app, runs its bundled server as the app does, and packages it for Linux to check it as a release is checked. [Another workflow](.github/workflows/e2e.yml) runs the end-to-end tests on Linux, macOS and Windows: for your pull request, and for every release candidate before it is published (a maintainer's own pull requests leave them to the release candidate). On a pull request, the tests on Windows, the packaged app and the end-to-end tests run only when it touches a file they depend on ([`scripts/ci-scope.ts`](scripts/ci-scope.ts)): the run's summary says which ran and why. A push to `main` runs the first two, not the end-to-end tests. If you make one of them read, import or ship a file its `IGNORES` list names, take the file off the list. Each workflow's last check (**CI passed**, **End-to-end passed**) stands for all its jobs. [A third](.github/workflows/docker.yml) builds the [Docker image](docs/docker.md) and checks it, on x86_64 and Arm, for a pull request that touches what it is made of or how it is published (each release's image goes to Docker Hub): a package the server imports at run time must be a dependency, not a development one, since the image installs without them (`npm ci --omit=dev`).

If your change affects what agents see or do, also try it in the app with at least one real CLI, and say which ones you used.

If your change moves an agent CLI to a newer version (`src/shared/cliVersions.ts`), check that version first with `npx tsx scripts/cli-check.ts <cli> --bin <the new one>` and run its live tests, say what they reported, and in the same commit save the new version's shapes (`--accept`) and update the user guide's line, in both languages, with the other docs that say which version a behaviour was seen with once you tried it again with it: see [Checking a CLI's new version](docs/developer-guide.md#checking-a-clis-new-version). The CLI versions workflow checks each new version on Linux and opens an issue (label `cli-check`, or appends to the CLI's open one) for every new version of a CLI with readable release notes, and for the others (Grok, Cursor, Muse Code) only when that check found a failed check or something removed.

If your change starts a CLI with a subcommand (or a flag that decides how it runs) that the oldest version Harness Relay starts does not have (`MIN_VERSIONS` in the same file), raise that minimum to the first version that has it, in the same commit, with the user guide's line in both languages: Harness Relay starts its CLIs without a terminal, and an older one takes a subcommand it does not know for a prompt (see [Checking a CLI's new version](docs/developer-guide.md#checking-a-clis-new-version)).

## Commit messages

Write commit messages in English.

- **Subject**: an imperative sentence about what the user gets, for example `Let agents ask the user before answering, and wait for the answer`.
- **Body**: short bullet points, grouped under headings when the commit spans several areas. Say what changed and why, mention any schema version bump, and list the docs and locales you updated.
- **Release note**: a commit pushed straight to `main` (maintainers only) ends with its release note, the same block a pull request's description has (below).

## Pull requests

The pull request template asks for these. In the description, say:

- what the change does and why, with a link to the issue it addresses;
- how you tested it (tests added, and which CLIs you ran it with);
- which docs and locale files you updated, or why none were needed;
- for UI changes, screenshots or a short recording, in both languages if the text changed, and on a phone-sized window if the layout changed;
- what the change means for the people who use Harness Relay, in the **Release note** section: a ```` ```release-note ```` block with its type (`feature`, `improvement`, `fix`, `docs` or `other`), what changed (`summary`) and what it means for them (`impact`), in English and in 繁體中文 (`summary-zh-TW`, `impact-zh-TW`), in their words, not a developer's. A release's notes list it under its type. The **Release note** check fails until the block is complete; one more block for each other thing the change does. See [Release notes](docs/developer-guide.md#release-notes).

A maintainer reviews every pull request. Expect questions and requests for changes; they are about fitting the change into the project, not about you.

Once your commits are in, the README's [Contributors](README.md#contributors) list adds you by itself (the Contributors workflow, `scripts/contributors.ts`). Someone who helped in another way (testing, ideas, reviews) is added by name in [`.github/contributors.json`](.github/contributors.json).

## Working with coding agents

You are welcome to write your change with Claude Code, Codex, Grok or any other agent, including from inside Harness Relay itself. [AGENTS.md](AGENTS.md) gives them the commands, the layout and the rules, and [CLAUDE.md](CLAUDE.md) imports it for Claude Code. You are still responsible for the result: read the diff, run the checks, and make sure every claim in the description is true.

When you change a rule that applies to everyone, change it in AGENTS.md and in this file (both languages).

## License

Harness Relay is licensed under the [Sustainable Use License](LICENSE): anyone may use and change it, and share it free of charge for non-commercial purposes, but not sell it (see the [README](README.md#license)). When you submit a contribution, you license it under the same terms, as part of Harness Relay.
