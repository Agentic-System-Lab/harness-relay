**English** | [繁體中文](README.zh-TW.md)

# Harness Relay

**Website:** https://harnessrelay.app/

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/Agentic-System-Lab/harness-relay/tree/latest-release?quickstart=1)

**Try it for free without installing anything:** open the newest release in a GitHub codespace of your own, with the six agent CLIs that are not open source installed and the app started, on an address only your GitHub account can open. See [Try it in GitHub Codespaces](docs/codespaces.md#steps).

---

[![Harness Relay in 83 seconds: a local AI team workspace built for AI-native users, powered by the AI CLIs you use. The lead agent designs a team of Claude Code, Codex and Grok for a question and they answer, you branch from a reply, the lead sorts the chats into a group, you turn the group into a project whose tasks message each other, you message a task to change course, and the free desktop app for macOS, Windows and Linux opens on your phone too](docs/media/intro-en.webp)](docs/media/intro-en.mp4)

**Built for AI-native users.** A local workspace where the real **Anthropic Claude Code, OpenAI Codex, xAI Grok, Google Antigravity, GitHub Copilot and Meta Muse Code** CLIs, and five open-source coding agents (**OpenCode, Goose, Cline, OpenHands and Pi**) on the model backends you choose, work together as your team. Whether you work on code, product specs, launch copy, research, lessons or everyday ops, give each member a role, choose how they take turns, and run everything on your own machine. Anything outside what you allow waits for your approval.

For each task or question, a lead agent picks a team from your templates (or adapts one, or designs a new one); the team starts right away, or waits for your confirmation if you prefer. Harness Relay runs the real CLIs with your own sign-ins and tools, passes each agent the messages it hasn't seen yet, and streams everything into one chat.

## Contents

- [Use cases](#use-cases)
- [Features](#features)
- [Requirements](#requirements)
- [Quick start](#quick-start)
  - [With Docker](#with-docker)
  - [Model connections](#model-connections)
- [Desktop app](#desktop-app)
- [Safety](#safety)
- [Scripts](#scripts)
- [Documentation](#documentation)
- [Discussions](#discussions)
- [Contributing](#contributing)
- [Contributors](#contributors)
- [License](#license)

## Use cases

Building with AI goes beyond code. These twelve real runs span eleven of the twelve curated scenario tool kits—engineering, product design, data & BI, investing, finance & legal, client ops, marketing, deep research, HR, game dev and hardware. Each example has a recording of the real run, with chapters, on the [website](https://harnessrelay.app/use-cases/).

- **[Split a release into a multi-task project](https://harnessrelay.app/use-cases/#ship-a-project)**: apply the Engineering & Shipping kit on-demand from the New project banner, let the lead member plan dependent subtasks on the Task Map, and watch parallel worktrees message downstream tasks and share deliverables into one project folder.
- **[Build a live prototype, then point at what to fix](https://harnessrelay.app/use-cases/#prototype-a-screen)**: attach three sign-up screenshots, preview and apply Auto Team’s recommended Product Specs & Prototyping skills on-demand, build a live HTML prototype in App Preview, and watch it auto-refresh after tagging a button with Point & ask.
- **[Diagnose a conversion drop and audit the SQL](https://harnessrelay.app/use-cases/#diagnose-metrics)**: apply the Data Engineering, BI & AI kit on-demand in Settings → Tools, let Auto Team attach data-exploration, sql-query-audit and metric-diagnosis, separate an SQL join fan-out bug from a real iOS 4.2 drop with an interactive summary card, inspect the SQL diff and compare Question usage.
- **[Tear down an earnings filing and debate the thesis](https://harnessrelay.app/use-cases/#investment-memo)**: attach an earnings release, 6-quarter CSV and call notes; even with Auto-confirm on, the run pauses on a standalone Recommended tools decision card to preview and apply Investing & Market Research skills, debates bull vs. bear into `MEMO.md`, and answers a private side follow-up.
- **[Close the month with interactive tables and lead review](https://harnessrelay.app/use-cases/#reconcile-accounts)**: attach a bank statement and a cash ledger, confirm Auto Team’s recommended `ledger-reconciliation` skill on-demand, reconcile independently in parallel into an interactive summary card with metrics, charts and a sortable table, and let lead review verify every number.
- **[Chase overdue invoices until they are settled](https://harnessrelay.app/use-cases/#collect-payments)**: apply the Client Comms & Operations kit on-demand, set up a weekday 09:00 automation with a goal using Harness Relay’s mail tools and `payment-followup`, approve reminders in the outbox, and watch it stop once every invoice is settled.
- **[Read the competition, then write the launch](https://harnessrelay.app/use-cases/#launch-copy)**: confirm Auto Team’s recommended Marketing, Copy & Video skills on-demand, let the agents read three competitors’ pricing pages in Harness Relay’s browser to draft taglines and a launch post, then branch the conversation to try another voice.
- **[What the research says, with every source](https://harnessrelay.app/use-cases/#literature-review)**: confirm Auto Team’s recommended Deep Research & Learning skills on-demand, let three agents search and debate primary studies with source links, jump straight to quoted claims from lead review, and highlight any passage for a private side follow-up.
- **[Build a structured hiring rubric and calibrate candidates](https://harnessrelay.app/use-cases/#hiring-rubric)**: attach three anonymized candidate interview packets, preview and install Auto Team’s recommended `interview-rubric` skill on-demand, answer the team’s mid-run question on quarterly priority, and review the calibrated `DECISION-PACKET.md` in Files.
- **[Build and optimize a playable canvas game three ways](https://harnessrelay.app/use-cases/#tune-a-game)**: confirm Auto Team’s recommended Game Dev & 3D Modeling profiling skills on-demand, let three members fix physics, particle lag and hitboxes in parallel git worktrees, compare diffs, apply the cleanest one, inspect Question usage and play it live in App Preview.
- **[Audit a PCB schematic, BOM and firmware bring-up](https://harnessrelay.app/use-cases/#review-pcb-bom)**: pick Hardware Design & Embedded in Settings → Tools, lock `check-bom-gerber` as a zero-network SHA-256 fixed command, apply the kit on-demand, and let the relay team catch USB-C CC, pull-up, BOM and missing Gerber drill blockers in `REV2-REVIEW.md`.
- **[Redline a contract, on your own model server](https://harnessrelay.app/use-cases/#contract-review)**: point Anthropic Claude Code, OpenAI Codex, xAI Grok and the lead member at Qwen4 35B-A3B on your own vLLM server, apply Finance & Legal Review (`contract-redline`) on-demand, and redline a vendor’s draft against your playbook in relay with a git diff and `REDLINE-MEMO.md`.

## Features

- **Eleven coding agents plus your own ACP harnesses, one local workspace**: the CLIs you already have, with their own tools, sessions and sign-ins, the open-source ones on your API keys or your own OpenAI-compatible server (with an isolated read-only dry-run test on each card to verify model connectivity), and any ACP-compatible stdio CLI you connect in Settings after automated compatibility and safety checks (blockers list reasons, fix suggestions and a one-click email report; design/safety deviations warn without blocking); pause any added member without signing out or deleting it to stop it from speaking in teams or joining new ones, and mix active members in one customizable team. ([Signing in](docs/user-guide.md#2-sign-in-to-each-agent--settings), [Pausing a member](docs/user-guide.md#pausing-and-resuming-a-member), [API keys and endpoints](docs/user-guide.md#model-connections), [Custom ACP harnesses](docs/user-guide.md#custom-acp-harnesses))
- **Member character avatars and role profiles**: every CLI member has an original cartoon character in its brand color that dynamically wears a fitted outfit matching its role in each chat (architect, builder, reviewer, security, designer, researcher, writer, or lead); click any avatar or role name to open an animated profile modal with its role description, and built-in/planned role names match your appearance language (`zh-TW` or English). On by default, with a toggle at the top of Settings → Members → Available members. ([Member character avatars](docs/user-guide.md#member-character-avatars))
- **A team for every question**: the lead agent picks or designs the team (roles, models, reasoning effort, turn order) from your templates; the team answers right away, or after you confirm it if you ask to, and, when you turn it on, the lead agent reviews the replies and marks what needs your attention. ([Auto team](docs/user-guide.md#auto-team), [templates](docs/user-guide.md#templates), [lead review](docs/user-guide.md#lead-review))
- **Results first**: focus reading folds each finished reply to its conclusion and gathers, after the round, what needs you, a summary of the lead review (whose card comes right under it) and each member's first sentence; coming back to a chat says what came in since you left. ([Focus reading](docs/user-guide.md#focus-reading))
- **Plain-language technical help**: set **Technical explanation depth** (plain language first, balanced, or full technical detail) globally or per chat/project, highlight any term for one-click **Explain plainly** in a private side thread, click **Let the team decide** on questions, choice cards, or project clarification, and skim skippable technical defaults or one-click question explanations on draft project plans. ([Technical explanation depth](docs/user-guide.md#technical-explanation-depth--plain-language-help))
- **AI collaboration coaching**: built-in 4-stage behavioral milestones (brief with context → split roles & review → trust guardrails & iterate → compound workflows), real-work team playbooks on New chat, Lead Brief Coach clarifications for vague prompts, quiet just-in-time workflow tips, personal coaching reviews in **Ask lead**, and plain-language safety guardrails. ([AI collaboration coaching](docs/user-guide.md#ai-collaboration-coaching))
- **Team checks**: set protected paths, a commit format, commands such as `npm test` and that the app opens in the preview for your whole team in Edit and Full access chats. Harness Relay checks the work itself, can send what fails back to the team, and runs hooks around supported tool calls. ([Team checks](docs/user-guide.md#team-checks))
- **The lead agent writes it for you**: say in a sentence what you want, and it writes a template, the team checks (reading the project first) or an automation for you to review and save; it also names new chats and suggests how to organize your groups, and agents propose an automation as a card when you ask for something to be done later or again. ([Lead agent](docs/user-guide.md#lead-member), [proposed automations](docs/user-guide.md#automations))
- **The lead agent remembers and suggests**: long-term memory keeps what members learn in one chat for later ones, as notes you can change, pin or set aside, which the lead agent tidies; and the lead agent suggests topics to explore from your chats (and, unless you untick it, your own sessions with the coding-agent CLIs outside Harness Relay), asking first and learning from what you decline. Both are on by default, in Settings → Members → Lead member, where you can adjust or turn them off, and give the lead member an agent config of its own (its CLI's MCP servers, skills, hooks, tools, instructions and memory) apart from the team members'. ([Long-term memory](docs/user-guide.md#long-term-memory), [suggestions to explore](docs/user-guide.md#suggestions-to-explore), [lead member](docs/user-guide.md#lead-member))
- **Agents talk to each other**: roundtable, parallel or relay, and `@mentions` to address one of them. ([Conversation rules](docs/user-guide.md#conversation-rules))
- **Replies that get through**: a turn whose model fails is tried again, then moved to another model or account of the same CLI, saying why; a conversation Harness Relay stopping cut off (an update, a restart, a crash) carries on by itself when it starts again; a member whose plan ran out answers again once its limit resets, and one whose CLI froze is stopped and tried again. ([When a model fails](docs/user-guide.md#4-chat), [Durable runs](docs/proposals/durable-runs.md))
- **Follow up with one member (and private side follow-ups).** Ask about an error code only one member mentioned in the last exchange to route your main reply to them, or select the follow-up button under a reply—or highlight any passage inside it—to ask that member privately in a side panel without adding it to the main conversation or showing other teammates. Past follow-ups mark the button and highlight the passage so you can reopen the history directly, including on shared pages. [Follow up with one member](docs/user-guide.md#follow-up-with-one-member)
- **Pick skills with `/`.** Type `/` to list the members' skills and send one straight to its member, with no team designed, or several, which the lead member gives to the members of the team it designs (in New chat, New automation and New project too); the built-in `harness-relay-doctor` walks you through leaving out what each CLI loads needlessly, for fewer tokens a turn. [Pick a skill with /](docs/user-guide.md#pick-a-skill-with-)
- **Question usage.** Expand the panel below your question to compare the input tokens, output tokens and cost reported for planning, model checks, member turns and lead review. [Question usage](docs/user-guide.md#question-usage)
- **Safe editing with git**: each working directory (up to eight per chat) becomes a git repository, each reply shows the files it changed with a diff, in parallel mode every agent works in its own worktree, and a chat started while another one changes the same folder works in a worktree of its own. ([Reviewing and applying changes](docs/user-guide.md#reviewing-and-applying-changes), [Two chats in one folder](docs/user-guide.md#two-chats-in-one-folder))
- **You stay in charge**: a permission per chat (read-only, edit, approve for me, full access), approvals in the chat for anything beyond it (with approve for me, the lead agent approves what it judges safe and asks you about the rest), agents that ask you rather than guess, or give you steps to tick off, a card for a secret that keeps it out of the chat and away from the agents, given only to a script Harness Relay runs itself in its own sandbox, a sign-in command you run from its card, the chat's browser handed to you to sign in to a site, and messages you can send while they reply. ([Approvals](docs/user-guide.md#approvals), [secrets and fixed commands](docs/user-guide.md#secrets-and-fixed-commands), [chatting](docs/user-guide.md#4-chat))
- **Everything live**: replies, reasoning, plans and tool activity stream in; Mermaid diagrams, LaTeX math, images and the files agents make show in the chat, where their videos and audio play; copy, edit or retry replies, and carry history into a new topic or child branch from the sidebar or a reply. ([Copying, editing and retrying](docs/user-guide.md#copying-editing-and-retrying), [branching](docs/user-guide.md#branching-a-conversation))
- **Harness Relay's own tools**: a browser of its own, mail and a calendar for the agents of every CLI (Grok's, Muse Code's, and the open-source agents' but OpenCode's, in full access only), through one MCP server; the browser comes to you when a page needs you (a sign-in, a CAPTCHA), in a window or in the chat, and what reaches other people waits in an outbox until you send it. Microsoft 365, Outlook.com and Google calendars and mail sign in in the browser (OAuth), their tokens kept from the agents. ([Harness Relay's tools](docs/user-guide.md#harness-relays-tools-browser-mail-and-calendar))
- **A computer for each working directory**: a Linux desktop the chats in one folder share ([Cua](https://github.com/trycua/cua), installed from Settings on its own) that their agents drive with screenshots, clicks, typing and commands while you watch beside the chat, and take control of whenever you like, or when an agent asks you to (a sign-in, a CAPTCHA). ([The chat's computer](docs/user-guide.md#the-chats-computer-cua))
- **Automations**: send the team a message when you run one, at set times (a review of yesterday's commits every weekday at 9:00), when something happens (a new mail, an event about to begin, a pull request or a failed CI run, a file; Harness Relay checks it itself), or when a program on this computer calls its webhook; an automation can track a goal across days until an agent says it is reached, and tries a failed run again. ([Automations](docs/user-guide.md#automations))
- **App previews** let you try an app from a reply or Files with one click, and open by themselves when the team makes one. Relay opens static HTML directly, detects the npm script to build a frontend or run a backend, or runs a `Dockerfile` or compose file in any language in Docker, showing its page or, for a terminal program, its terminal. You can copy errors to your chat draft. [Previewing an app](docs/user-guide.md#previewing-an-app)
- **Publishing to the cloud**: once a preview works, publish it in one click to your own free Render (sites and backends) and Neon (PostgreSQL) accounts, through a private GitHub repository of yours. [Publishing an app](docs/user-guide.md#publishing-an-app)
- **Meeting and video notes**: a live transcript beside the chat, with no bot joining the call: record a meeting's audio and your microphone, or keep a transcript of a YouTube video or an online course as you watch, snap the screen and ask the team about what you just heard or saw, then get a summary with clickable timestamps; transcribed on your computer or by a cloud speech model, and no video file is kept. ([Meeting notes](docs/user-guide.md#meeting-notes), [step by step](https://harnessrelay.app/docs/meetings/))
- **Files, voice and sharing**: attach files, folders and screenshots, browse the working directory and edit, upload or delete files there (from a phone too), dictate with voice input that stays on your computer, listen to replies, spoken round briefings and Ask lead answers (system, cloud or optional local Kokoro voices), and share a chat as Markdown or a link. ([Browsing files](docs/user-guide.md#browsing-files), [voice input](docs/user-guide.md#voice-input), [voice output](docs/user-guide.md#voice-output), [sharing](docs/user-guide.md#sharing-a-conversation))
- **Projects**: split a complex task into several subtasks (chats) in a project (**New project**, or make a group one), or start with a read-only 1-on-1 requirements-clarification chat with the lead member to synthesize a refined goal and formatted requirements brief (and revisit it anytime mid-project to review and adjust active tasks); they share a goal, a board and folders, and their members message each other, while each chat keeps its own team, context and worktree, whose work reaches the project's once Relay has checked it for secrets and conflicts. Related projects can be explicitly linked (`depends-on`, `peer`, `reference`) to share published working-state ledger entries read-only, coordinate semi-automatically through Lead-to-Lead relays, and view all connections on the Cross-Project Map (`#/projects/map`). Each task can wait for your review before the project goes on. Moving a chat in or out warns you first. ([Projects](docs/user-guide.md#projects))
- **Organised**: groups, pinned chats at the top, search, read-only **Ask lead** (text, file/folder, or voice Q&A across all chats, automations, projects and how-to questions with one-click routing), each chat's status in the sidebar, notifications and sound, as push notifications on a phone, and a bell that keeps every notification, the same in every browser. ([Groups](docs/user-guide.md#groups), [pinned chats](docs/user-guide.md#pinned-conversations), [search](docs/user-guide.md#search), [ask the lead member](docs/user-guide.md#ask-the-lead-member), [notifications](docs/user-guide.md#notifications-and-sound), [notification inbox](docs/user-guide.md#notification-inbox))
- **Settings → Tools (Recommended scenario kits, Common apps & Tool library)**: pick from twelve workflow kits (59 vetted offline skills with optional zero-dependency locked sandboxed scripts, 68 official first-party HTTPS MCP servers including Expo, BrowserStack, Figma, PostHog, Dagster+, Neon, Supabase, Greenhouse, Ramp, Mercury, Klaviyo, Mux, Microchip, Espressif, Nordic, Socket, Cloudflare Radar & Audit Logs, Chainguard, Linear, Sentry, Notion, Meshy 3D and more, 27 official CLIs—including `manim`, `hyperframes`, `dbt`, `mb` (Metabase), `uv`, `kicad-cli`, `pio`, `verilator`, `semgrep`, `trivy`, `gitleaks`, `osv-scanner`, `syft`, `promptfoo`, `garak`, with isolated one-click install/remove in Relay's private `clis/` folder for `gh`, `duckdb`, `pandoc`, `uv`, `metabase`, `eas`, and `firebase`—plus built-in apps) in one click—on-demand by default so unrelated chats pay zero token overhead, never auto-upgraded, previewable and editable inline with format validation, and customizable or removable anytime; Auto team can also suggest relevant tools on the plan card while keeping full manual tool library control right below. [Recommended scenario kits & common apps](docs/user-guide.md#common-apps)
- **The agents' own features**: per account, each CLI's own subagents and Claude Code's workflows on or off; a subagent's steps shown under the step that started it; a message sent straight into the speaking member's running turn; context windows for your own models; a member's own limit. ([Subagents and workflows](docs/user-guide.md#subagents-and-workflows))
- **Background jobs**: a member hands a long command (training, a long test suite) to Harness Relay, which runs it after the member's turn, in Harness Relay's own sandbox below full access, and wakes the member when it ends; on by default, in the tool library. ([Background jobs](docs/user-guide.md#background-jobs))
- **Interactive replies**: members across all eleven CLIs—even in read-only chats—can reply with interactive cards (metrics, native charts, sortable tables, comparisons, timelines, live calculators and decision cards) and zero-network sandboxed canvases that expand beside the chat; on by default, in the tool library. ([Interactive replies](docs/user-guide.md#interactive-replies))
- **Labs**: experimental features, each off until you turn it on, each with what it costs. Ways for agents to use Harness Relay's tools, one at a time: script them in Harness Relay's own sandbox (CodeAct), or read a long text in parts with a model you choose (RLM). And a decision model: an open-source System 1 model (Laya, Winnow or Von, set up in one click, or your own endpoint) in front of the lead agent that settles routing and triage in tens of milliseconds, for fewer tokens and less waiting, and leaves the decision to the lead agent whenever it is not sure. ([Labs](docs/user-guide.md#labs))
- **Set up once for every CLI**: a CLI not found installs from its card in one click (and removes again), a tool library of MCP servers (those that sign in with OAuth signed in from it), skills and memory, several accounts per CLI, each account's plan usage, what each CLI loads by itself, and the agents' sessions in [AgentsView](https://www.agentsview.io). ([Installing a CLI](docs/user-guide.md#installing-a-cli-from-settings), [tool library](docs/user-guide.md#tool-library-mcp-servers-skills-and-memory), [accounts](docs/user-guide.md#more-than-one-account), [plan usage](docs/user-guide.md#plan-usage), [AgentsView](docs/user-guide.md#members-work-history-the-clis-own-folder-and-agentsview))
- **Local-first, on your devices**: one SQLite file and a server on `127.0.0.1`; your phone through Tailscale; an optional desktop app; English and 繁體中文. ([Use it from your phone](docs/remote-access.md#1-share-the-server-with-your-tailnet), [desktop app](#desktop-app))

Every feature, step by step, is in the [user guide](docs/user-guide.md).

## Requirements

- Node.js **24.11+** (Node 24 LTS; it uses the built-in `node:sqlite`), or Docker instead ([With Docker](#with-docker)).
- Any of the agent CLIs, installed and on your `PATH`, or [installed from Settings](docs/user-guide.md#installing-a-cli-from-settings) with one click; you don't need them all. [Installing the agent CLIs](docs/user-guide.md#installing-the-agent-clis) lists each one, how to install it, the versions checked, and what the sandboxes need (on Linux, `bubblewrap`, `socat` and `ripgrep` for the open-source agents), which [Settings can install](docs/user-guide.md#setting-up-the-sandboxes).
- [Git](https://git-scm.com/downloads), for edit and parallel modes.

## Quick start

```bash
git clone https://github.com/Agentic-System-Lab/harness-relay
cd harness-relay
npm install
npm run build
npm start
```

Open the sign-in link `npm start` prints in the terminal (`http://127.0.0.1:8787/#code=…`; Harness Relay takes only browsers that signed in, see [Safety](#safety)), then open **Settings** to find a ready assistant or connect one. Choose **Start a new chat**, enter your question, check the working directory and permission, and send. You can review the proposed team before it answers or let it start right away.

- After a `git pull`, run `npm install` and `npm run build` again, then `npm start`.
- To use it from your phone, share it with your tailnet: [Use it from your phone (Tailscale)](docs/remote-access.md#1-share-the-server-with-your-tailnet).
- Working on Harness Relay itself? Run `npm run dev` instead (at http://localhost:5173, or the next free port when that one is taken): see [Running](docs/developer-guide.md#running) in the developer guide.

### With Docker

On a server, a cloud machine or your own computer, without Node.js: Docker Compose builds the image and starts it, with the sandboxes' packages in it and its data in Docker volumes.

```bash
git clone --branch latest-release https://github.com/Agentic-System-Lab/harness-relay
cd harness-relay
mkdir -p workspace
docker compose up -d --build
docker compose logs relay
```

Open the sign-in link it shows, on the same machine (the port is on `127.0.0.1` only; from another computer, through an SSH tunnel, Tailscale or HTTPS), and install the members from **Settings**. Releases also put their image on Docker Hub ([`agenticsystemlab/harness-relay`](https://hub.docker.com/r/agenticsystemlab/harness-relay), x86_64 and arm64; its tags list which), to skip the build, with an offline image beside it that comes with voice input's models and Cua's program. Running as your own user, the folders it works in, the browser tools, the computer beside it, a cloud machine, a machine without internet (an image that comes with the members, for your own model server) and what works differently: [Run it with Docker](docs/docker.md).

<a id="open-source-agents-and-model-backends"></a>
<a id="open-source-agents-and-custom-models"></a>
<a id="api-keys-and-endpoints-for-open-source-agents"></a>

### Model connections

In **Settings → Members → Model connections**, **API keys for open-source assistants** lets OpenCode, Goose, Cline, OpenHands and Pi use an OpenAI, Anthropic or xAI key. Those five agents and Anthropic Claude Code, OpenAI Codex, xAI Grok and GitHub Copilot can also use **Custom endpoints**. Expand it to connect your own OpenAI-compatible server (vLLM, Ollama, LM Studio or llama.cpp). Enter its base URL and optional key, click **Load models**, select the models you want and click **Save**. Relay checks selected and manually entered IDs. If the server offers no model metadata, Relay asks before saving the IDs unverified. Give a member a model as `backend/model`, such as `openai/gpt-5.4-nano` or `homelab/muse-glimmer-30b-nvfp4`. The Claude subscription and Grok sign-in are unavailable to these five open-source agents.

How to set them up, and what to expect from each agent: [Model connections](docs/user-guide.md#model-connections) in the user guide. How each one works: [OpenCode](docs/open-agents.md#opencode), [Goose](docs/open-agents.md#goose), [Cline](docs/open-agents.md#cline), [OpenHands](docs/open-agents.md#openhands) and [Pi](docs/open-agents.md#pi), in Open agents.

## Desktop app

Rather not keep a terminal open? The desktop app for macOS (Apple Silicon), Windows and Linux runs the same server in the background and shows the chat in a window of its own. Closing the window leaves the server running behind an icon in the menu bar or system tray, so your phone keeps working. It can open at login, keep the computer awake, share with your phone in one click, and updates itself. The app can install the agent CLIs from Settings and offers to [install Git when needed](docs/user-guide.md#conversation-rules). The open-source agents’ sandbox may need Node.js.

Download it from the [website](https://harnessrelay.app/) or [Releases](https://github.com/Agentic-System-Lab/harness-relay/releases). The installers are not signed yet, so the system warns the first time: [Desktop app](docs/user-guide.md#desktop-app) in the user guide says what to do, how updates work and how to build one yourself.

## Safety

Agents can change your files and run commands, so Harness Relay keeps them within the bounds you set:

- **A permission per conversation**: read-only, edit, approve for me or full access. Full access lets agents run any command without asking, so use it only in directories you trust; below it, anything beyond the permission is asked in the chat (with approve for me, after the lead agent reviewed it: what it judges safe goes ahead, pushing and publishing never do).
- **OS sandboxes below full access**: Anthropic Claude Code, OpenAI Codex, xAI Grok, Google Antigravity (`agy` ≥ 1.6.2 on macOS and Linux with unprivileged user namespaces), GitHub Copilot and Meta Muse Code use their own, and the five open-source agents run in [Harness Relay's own](docs/sandboxing.md#harness-relays-own-sandbox). Where Google Antigravity's terminal sandbox is unavailable (native Windows, older `agy`, or restricted Linux user namespaces), every command it wants to run asks you first. The sandboxes differ, above all on the network (in edit mode, project code that Grok or Copilot runs can still reach it), and fewer of them work on native Windows, so use read-only for code or instructions you don't trust. Platform by platform: [OS sandboxes by platform](docs/sandboxing.md#platforms); CLI by CLI: [Architecture → Permission mapping](docs/architecture.md#permission-mapping).
- **Places agents cannot reach**: below full access, your browsers' folders and Harness Relay's database; and edit mode is refused in a folder that holds Harness Relay itself, your home folder or a CLI's own folder. ([What agents may not read or write](docs/sandboxing.md#what-agents-may-not-read-or-write))
- **Only your browsers**: the server binds to `127.0.0.1`, rejects cross-site requests and takes only browsers you signed in. Share it only with your tailnet, through `tailscale serve`. ([Architecture → Security](docs/architecture.md#security), [Use it from your phone → Security](docs/remote-access.md#security))
- **Keys in your credential store**: API keys and MCP servers' secret values go to the macOS Keychain, Windows Credential Manager or the Secret Service on Linux; on a system without one, into the database, encrypted. ([API keys](docs/user-guide.md#api-keys-optional))
- **Each CLI only its own model keys**: a model provider's key in the environment Harness Relay was started with goes only to that provider's CLI, unless you pass it on under Settings → Advanced → Environment variables. ([Environment variables](docs/user-guide.md#environment-variables))

## Scripts

| Command | What it does |
| --- | --- |
| `npm start` | Serve the built UI and the API from one process on http://127.0.0.1:8787 |
| `npm run login` | Print another one-time sign-in link, for when the one `npm start` printed is used or old |
| `npm run dev` | For development: the API server (port 8789, auto-restart) and Vite (port 5173), each on the next free port when its own is taken |
| `npm run format:check`, `npm run typecheck`, `npm test`, `npm run build` | What CI runs for every pull request (`npm run format` formats the code with Prettier) |

The other commands (end-to-end tests, the desktop app, the website, the demo, [checking an agent CLI's new version](docs/developer-guide.md#checking-a-clis-new-version)) are in the [developer guide](docs/developer-guide.md#running), with what [CI](docs/developer-guide.md#continuous-integration) runs.

## Documentation

To learn to use Harness Relay, start with the [docs on the website](https://harnessrelay.app/docs/), a page per task. The documents below go into every detail, and into how it works.

| | English | 繁體中文 |
| --- | --- | --- |
| User guide | [docs/user-guide.md](docs/user-guide.md) | [docs/user-guide.zh-TW.md](docs/user-guide.zh-TW.md) |
| Architecture | [docs/architecture.md](docs/architecture.md) | [docs/architecture.zh-TW.md](docs/architecture.zh-TW.md) |
| Developer guide | [docs/developer-guide.md](docs/developer-guide.md) | [docs/developer-guide.zh-TW.md](docs/developer-guide.zh-TW.md) |
| Use it from your phone (Tailscale) | [docs/remote-access.md](docs/remote-access.md) | [docs/remote-access.zh-TW.md](docs/remote-access.zh-TW.md) |
| Try it in GitHub Codespaces | [docs/codespaces.md](docs/codespaces.md) | [docs/codespaces.zh-TW.md](docs/codespaces.zh-TW.md) |
| Run it with Docker | [docs/docker.md](docs/docker.md) | [docs/docker.zh-TW.md](docs/docker.zh-TW.md) |
| Open agents (OpenCode, Goose, Cline, OpenHands, Pi) | [docs/open-agents.md](docs/open-agents.md) | [docs/open-agents.zh-TW.md](docs/open-agents.zh-TW.md) |
| OS sandboxes by platform | [docs/sandboxing.md](docs/sandboxing.md) | [docs/sandboxing.zh-TW.md](docs/sandboxing.zh-TW.md) |
| Adding a coding agent | [docs/adding-a-coding-agent.md](docs/adding-a-coding-agent.md) | [docs/adding-a-coding-agent.zh-TW.md](docs/adding-a-coding-agent.zh-TW.md) |
| End-to-end test scenarios | [e2e/README.md](e2e/README.md) | [e2e/README.zh-TW.md](e2e/README.zh-TW.md) |
| Desktop app, for developers | [desktop/README.md](desktop/README.md) | [desktop/README.zh-TW.md](desktop/README.zh-TW.md) |
| Proposals (not implemented yet) | [docs/proposals/README.md](docs/proposals/README.md) | [docs/proposals/README.zh-TW.md](docs/proposals/README.zh-TW.md) |

## Discussions

Questions, ideas and what you made with Harness Relay are welcome in [GitHub Discussions](https://github.com/Agentic-System-Lab/harness-relay/discussions). To report a bug, open an [issue](https://github.com/Agentic-System-Lab/harness-relay/issues/new/choose) instead.

- [Q&A](https://github.com/Agentic-System-Lab/harness-relay/discussions/categories/q-a): ask how to do something, or why it works as it does
- [Ideas](https://github.com/Agentic-System-Lab/harness-relay/discussions/categories/ideas): suggest a feature or a change, and talk it over
- [Show and tell](https://github.com/Agentic-System-Lab/harness-relay/discussions/categories/show-and-tell): share a team, a template or a way of working you made
- [Announcements](https://github.com/Agentic-System-Lab/harness-relay/discussions/categories/announcements): releases and news from the maintainers
- [Polls](https://github.com/Agentic-System-Lab/harness-relay/discussions/categories/polls): vote on questions put to everyone
- [General](https://github.com/Agentic-System-Lab/harness-relay/discussions/categories/general): anything else

## Contributing

Bug reports, ideas and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to report a problem, set up the project and prepare a change; every change to user-facing text or docs comes in both English and 繁體中文. You can also [report a problem](docs/user-guide.md#reporting-a-problem) from the app. Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md). Found a security problem? Report it privately, as [SECURITY.md](SECURITY.md#reporting-a-vulnerability) explains.

## Contributors

Thanks to everyone who has helped make Harness Relay. A workflow keeps this list up to date from the repository's commits; people who helped in other ways (testing, ideas, reviews) are added in [`.github/contributors.json`](.github/contributors.json).

<!-- contributors:start -->
<table>
  <tr>
    <td align="center" valign="top" width="120"><a href="https://github.com/sergiobuilds"><img src="https://avatars.githubusercontent.com/u/252875119?v=4&amp;s=128" width="64" height="64" alt=""><br><sub><b>Jeongseung Lee</b></sub></a></td>
    <td align="center" valign="top" width="120"><a href="https://github.com/davidho27941"><img src="https://avatars.githubusercontent.com/u/49113240?v=4&amp;s=128" width="64" height="64" alt=""><br><sub><b>Ta Wei (David) Ho</b></sub></a></td>
  </tr>
</table>
<!-- contributors:end -->

## Plans & Pricing

- **Free (US$0)**: Basic multi-AI collaboration with up to **1 project**, **3 team members** per conversation, **3 automations**, and **3 meeting notes**.
- **Pro Monthly (US$9.99/month)**: Unlimited projects, team members, automations, and meeting notes on up to **3 devices**, with a **14-day offline grace period**; cancel anytime via Paddle Customer Portal.
- **Pro Perpetual (US$79.99 one-time)**: Permanent offline Ed25519 license for every version released within **1 year of purchase** (`updatesUntil`), up to **3 devices**, with automatic desktop updater protection so updates never accidentally downgrade a perpetual build.

See [harnessrelay.app/pricing/](https://harnessrelay.app/pricing/) and activate keys under **Settings → Advanced → Plan & license**.

## License

Harness Relay's code is licensed under the [Sustainable Use License](LICENSE) (version 1.0, written by n8n; SPDX [`SUL-1.0`](https://spdx.org/licenses/SUL-1.0.html)), a [fair-code](https://faircode.io/) license. You may use and change it for your own internal business purposes, at work included, or for personal or non-commercial use, and share it, changed or not, free of charge for non-commercial purposes, with its terms (and a notice saying you changed it, if you did). You may not sell it: neither charge for copies of it nor offer it to others for a fee, as a hosted service, say. It is source-available software, not open source as the Open Source Initiative defines it. The libraries and fonts it includes keep their own licenses. This is a summary; the terms are those in [LICENSE](LICENSE).
