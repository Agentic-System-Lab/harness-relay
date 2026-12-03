**English** | [繁體中文](generative-ui.zh-TW.md)

# Generative UI Integration: Dynamic and Intelligent Agent Responses

> **Status: Implemented (all three tiers across all twelve CLIs + Bend 2 formal proofs).** Built on the `feat/generative-ui` branch with a toggle in **Settings → Advanced → Tool library → Interactive replies** (on by default; `RELAY_GENERATIVE_UI=off` starts it off), verified across all 12 coding agent providers in offline integration tests, live CLI checks (Codex, Grok, Cursor, Antigravity), and Bend 2 formal proofs (`bend/generative_ui.bend`, `LAWS.bend`, `PROOF.bend`, and `test/bend-verify.test.ts`). See the [architecture](../architecture.md), [developer guide](../developer-guide.md), and [user guide](../user-guide.md) for current details. Open [`design/preview/generative-ui.html`](../../design/preview/generative-ui.html) in a browser to explore the design prototype.

## Contents

1. [Why Now (Current State and Gaps)](#1-why-now-current-state-and-gaps)
2. [Design Principles and Scope](#2-design-principles-and-scope)
3. [Architecture Overview (Three-Tier Progressive Presentation)](#3-architecture-overview-three-tier-progressive-presentation)
4. [Tier 1: Declarative Native UI (`relay-ui`)](#4-tier-1-declarative-native-ui-relay-ui)
5. [Tier 2: Safe Reactive State (Zero-JS Live Interactivity)](#5-tier-2-safe-reactive-state-zero-js-live-interactivity)
6. [Tier 3: Sandboxed Interactive Canvas (`relay-html`)](#6-tier-3-sandboxed-interactive-canvas-relay-html)
7. [Intelligent Presentation and Streaming Experience](#7-intelligent-presentation-and-streaming-experience)
8. [Multi-Agent Orchestration, Pause, Branching, and Sharing](#8-multi-agent-orchestration-pause-branching-and-sharing)
9. [UI/UX Rules (Design Language v1 Compliance)](#9-uiux-rules-design-language-v1-compliance)
10. [Security Model and Threat Matrix](#10-security-model-and-threat-matrix)
11. [Formal Verification (Bend 2 Invariants)](#11-formal-verification-bend-2-invariants)
12. [Data Model, Database, and HTTP API](#12-data-model-database-and-http-api)
13. [Phased Implementation Roadmap](#13-phased-implementation-roadmap)
14. [Alternatives Considered and Open Questions](#14-alternatives-considered-and-open-questions)
15. [Testing Strategy](#15-testing-strategy)

---

## 1. Why Now (Current State and Gaps)

### What exists today

Harness Relay already has a mature structured-card and app-preview pipeline:

- **Turn post-processing and dedicated cards** (`src/server/orchestrator.ts`): when a member's turn finishes, Harness Relay extracts `<remember>` / `<forget>` (`takeMemory`), `<schedule>` (`takeSchedule`), `<task-*>` (`takeTask`), `<secret>` / `<command>` / `<interactive>` (`takeHandoffs`), `<progress>` (`takeProgress`), `[ASK_USER]` (`takeAsk`), and `<steps>` (`takeSteps`) into persistent `MessagePart` entries in SQLite. During streaming, `MessageItem.tsx` hides unfinished blocks using `without*` filters.
- **Static visuals and App Preview**: replies support GFM Markdown, local images/videos via the `/media` endpoint, static ```` ```mermaid ```` diagrams rendered as `<img>` SVGs, `ResultCard.tsx` for generated documents, and a full static/container **App Preview** runtime (`src/server/appPreviews.ts`, `previewContainer.ts`, `previewRuntime.ts`).
- **Question pausing and per-agent resume**: `[ASK_USER]` and `<steps>` mark `msg.asked = true` and persist `conversation.pause` (`RunPause`). In parallel mode, answering one agent's `<steps>` card resumes that agent first via `StartOptions.answers` while keeping other waiting askers paused (`askingReplies()`).
- **Right-hand side panel slot**: Files, App Preview, and Computer share a resizable side panel (`--preview-width` + `PanelDivider.tsx`) that collapses to a full-screen overlay on mobile with a unified `DialogClose` button.

### What is missing

1. **Walls of text for high-density answers**: when comparing three vendor quotes, analyzing benchmarks, weighing architecture trade-offs, or explaining financial math, agents can only emit long Markdown prose and static tables—users cannot sort, filter, switch perspectives, or explore parameters interactively.
2. **Typing-only clarification and decisions**: `[ASK_USER]` renders options as plain prose; users must type back their choices by hand. `<steps>` solves external user checklists, not option selection or structured parameter forms.
3. **Missing lightweight interactive middle tier**: there is a wide gap between static Markdown and spinning up a multi-file App Preview (Docker / separate origin). Read-only chats and quick questions (such as the New Chat example pills "Plan a Tokyo trip" and "Explain compound interest") cannot present live calculators, interactive charts, or tailored visual explainers.
4. **Cross-member comparison friction**: roundtable, parallel, and lead-review outputs often synthesize multi-angle insights without consistent KPI cards, comparison matrices, or progressive disclosure containers.

---

## 2. Design Principles and Scope

### Goals

- **Uniform across all 12 CLIs, including Read-Only mode**: uses text-native structured blocks with tolerant parsing—no vendor-specific function-calling schemas or MCP UI extensions—so Claude Code, Codex, Grok, Cursor, Antigravity, Copilot, Muse Code, and all five open agents work identically.
- **Native first, canvas second, full App Preview for multi-file apps**: prefer zero-JS declarative native components (`relay-ui`) that inherit Design Language v1 automatically; escalate to a network-isolated opaque-origin canvas (`relay-html`) only for bespoke simulations or visuals; keep multi-file apps on App Preview.
- **Never duplicate or bypass security/workflow cards**: Outbox, Approvals, `<secret>`, `<command>`, `<interactive>`, `<steps>`, and `<schedule>` keep their dedicated pipelines. Generative UI must never impersonate or replace them.
- **Fluid streaming, graceful degradation**: never flash raw partial JSON to users while streaming; malformed or over-limit blocks degrade cleanly to readable text/code.
- **Human always in the loop**: no interactive canvas can silently submit messages or trigger agent turns; explicit user confirmation is always required.

### Non-goals

- Replacing App Preview's multi-file build, Docker container runtime, or cloud publishing.
- Letting agents programmatically click or operate their own Generative UI widgets.
- Loading external scripts, fonts, or chart libraries from remote CDNs.
- Using MCP Apps (`ui://`) or AG-UI as the primary transport (see Section 14; however, the declarative catalog aligns conceptually with A2UI so future adapter mapping remains straightforward).

---

## 3. Architecture Overview (Three-Tier Progressive Presentation)

Generative UI uses a **three-tier progressive ladder**, matching each reply to the lightest and safest presentation layer:

```mermaid
flowchart TD
  CLI["12 Agent CLIs Streaming Output"] --> STREAM["Streaming Mask & Incremental Parser\nwithoutUiTail() + parseUiIncremental()"]

  STREAM --> T1["Tier 1: Declarative Native UI\nrelay-ui block\nZero JS · Design Language v1 Components"]
  STREAM --> T2["Tier 2: Safe Reactive State\nrelay-ui state + pure AST expressions\nNo eval · Live calculators & conditional fields"]
  STREAM --> T3["Tier 3: Sandboxed Interactive Canvas\nrelay-html block / embedded .html\niframe srcdoc · opaque origin · zero network"]

  T1 --> MODE{"Contains interactive decision inputs?"}
  T2 --> MODE

  MODE -- "Display / Explore only\n(metrics, chart, table, tabs, comparison)" --> RENDER["Inline in chat stream\nSort / filter / tabs / live sliders\nDoes not pause team"]
  MODE -- "Needs user answer\n(choice, form inputs, actions)" --> PAUSE["Turn end: takeUi() extracts MessagePart\nMarks asked=true · enters RunPause"]

  PAUSE -- "User submits answer" --> VALIDATE["POST /api/conversations/:id/messages/:msgId/ui-answer\nServer validates against original schema"]
  VALIDATE --> MSG["Posts readable user summary message\n+ structured <ui_response> block\nResumes asking agent (StartOptions.answers)"]

  T3 --> SANDBOX["Inject immutable CSP + theme token bridge\nInline card (expandable to right side panel)"]
  SANDBOX -- "window.relay.prefill(text)" --> COMPOSER["Fills composer input (never auto-sends)"]
  SANDBOX -- "window.relay.proposeAnswer(summary, data)" --> CONFIRM["Native confirmation bar below card\nSends only on user click"]
```

### Layer Boundaries

| User Need | Target Layer | Examples |
| --- | --- | --- |
| Quick Q&A, code explanation, simple diagram | Plain Markdown + Mermaid | Explaining a function, sequence diagram |
| Comparisons, structured data, multi-angle reports, option picking, forms | **Tier 1: `relay-ui` Native Components** | Vendor quote matrix, direction picker, sortable table, tabbed brief |
| Parameter exploration, live chart updates, dynamic form fields | **Tier 2: `relay-ui` + Reactive State** | Compound interest calculator, pricing sliders, conditional schedule inputs |
| Custom interactive simulations, geometric/algorithm visuals | **Tier 3: `relay-html` Sandboxed Canvas** | Sorting algorithm stepper, interactive physics/math canvas |
| Multi-file web apps, backends, cloud publish | Existing **App Preview** (dedicated origin / Docker) | React/Vite app, full-stack app with database |
| External steps, secrets, outgoing messages | Existing **Handoff & Outbox Cards** | `<steps>`, `<secret>`, `<command>`, `outbox` |

---

## 4. Tier 1: Declarative Native UI (`relay-ui`)

### 4.1 Block Syntax and Extraction

Agents emit a fenced `relay-ui` JSON block (tolerant `<relay-ui>…</relay-ui>` alias also accepted; fenced block is taught in the briefing):

````markdown
```relay-ui
{
  "version": 1,
  "title": "Vendor Quote Comparison & Selection",
  "subtitle": "12-month total cost and delivery risk",
  "intent": "decide",
  "components": [
    {
      "type": "metrics",
      "items": [
        { "label": "Lowest Annual Cost", "value": "$13,100", "delta": "-18%", "tone": "ok", "note": "Vendor B" },
        { "label": "Fastest Delivery", "value": "3 weeks", "tone": "info", "note": "Vendor A" },
        { "label": "Missing Clauses", "value": "2 items", "tone": "warn", "note": "Check warranty" }
      ]
    },
    {
      "type": "comparison",
      "id": "vendor",
      "selectable": true,
      "columns": ["Annual Cost", "Delivery", "Support SLA"],
      "options": [
        { "value": "A", "title": "Vendor A · Fastest Launch", "cells": ["$15,900", "3 weeks", "8×5"], "pros": ["Shortest timeline"], "cons": ["Highest cost"] },
        { "value": "B", "title": "Vendor B · Best Value", "recommended": true, "cells": ["$13,100", "5 weeks", "24×7"], "pros": ["Lowest cost", "Full-year support"], "cons": ["Needs security addendum"] },
        { "value": "C", "title": "Vendor C · Modular", "cells": ["$14,500", "4 weeks", "12×5"], "pros": ["Phased milestones"], "cons": ["Add-ons billed extra"] }
      ]
    },
    {
      "type": "toggle",
      "id": "include_security_clause",
      "label": "Request the security addendum when drafting the reply email",
      "default": true
    }
  ],
  "submit": "Select this option and draft reply"
}
```
````

- **Persistent `MessagePart` extraction (`type: 'ui'`)**: matching `<steps>` and `<schedule>`, extracting blocks into `MessagePart` entries at turn completion allows server-side answer validation, cross-device answer sync (desktop & phone), clean reset on conversation branching, and clean text indexing for search and agent forwarding.
- **Per-reply cap**: up to **3** `relay-ui` blocks per reply, at most **1** interactive decision block (`intent: "decide"` or containing non-local inputs). Excess blocks stay as plain code with a subtle note.

### 4.2 Component Catalog (v1)

#### A. Display & Exploration Components (Non-blocking)

| `type` | Purpose | Key Fields | Built-in Interactivity |
| --- | --- | --- | --- |
| `metrics` | KPI / stat strip | `items[]`: `{ label, value, unit?, delta?, tone?('neutral'\|'ok'\|'info'\|'warn'\|'danger'), note?, sparkline?: number[] }` | Responsive grid, reactive value bindings, pure-SVG sparkline |
| `chart` | Native interactive SVG chart (zero chart library) | `kind` (`bar`\|`line`\|`area`\|`pie`\|`donut`), `labels[]`, `series[]` (`name`, `values[]`, `color?`), `unit?`, `stacked?`, `height?` | Hover/tap tooltip, clickable legend series toggle, accessible "Data table" view toggle |
| `table` | Explorable data table | `columns[]` (`key`, `label`, `align?`, `sortable?`, `kind?('text'\|'number'\|'badge'\|'link')`), `rows[]`, `searchable?`, `pageSize?` | Live search filter, column sorting, status pills, CSV copy, mobile card stacking on narrow screens |
| `comparison` | Side-by-side decision matrix | `columns[]`, `options[]` (`value`, `title`, `subtitle?`, `recommended?`, `cells[]`, `pros?`, `cons?`), `id?`, `selectable?` | "Differences only" toggle; when `selectable: true`, acts as a single-select decision control |
| `timeline` | Roadmap / milestone flow | `items[]`: `{ title, status('done'\|'doing'\|'blocked'\|'todo'), detail?, meta? }` | Semantic status dots, expandable details |
| `callout` | Highlight / risk box | `tone` (`info`\|`ok`\|`warn`\|`danger`), `title?`, `text` (Markdown) | Left-border callout respecting Design Language color discipline |
| `markdown` | Embedded prose | `text` | Rendered via existing `remarkRelay` security pipeline |
| `kv` | Key-value summary | `items[]`: `{ key, value, mono?, copyable? }` | Compact structured facts with per-item copy |

#### B. Layout & Progressive Disclosure Components

| `type` | Purpose | Key Fields | Behavior |
| --- | --- | --- | --- |
| `tabs` | Multi-angle tabbed view | `tabs[]`: `{ id, label, badge?, components[] }`, `defaultTab?` | Single-line segmented bar (no wrapped button labels; horizontal scroll on narrow screens) |
| `accordion` | Collapsible sections | `items[]`: `{ id, title, summary?, open?, components[] }` | Hides technical details or supporting evidence until opened |
| `grid` | Responsive columns | `columns` (`2` \| `3`), `components[]` | 2–3 columns on desktop, collapses cleanly to 1 column at ≤ 600px |

#### C. Decision & Input Components (Pauses team when not `intent: "explore"`)

| `type` | Purpose | Key Fields | Behavior |
| --- | --- | --- | --- |
| `choice` | Single / multi-select cards | `id`, `label`, `options[]` (`value`, `label`, `description?`, `recommended?`, `tag?`), `multiple?`, `allowOther?`, `default?`, `required?` | Option cards for ≤ 4 items; optional `instant: true` for single-question one-click submit; `allowOther` reveals inline text input |
| `input` | Text / textarea / number / date / time | `id`, `label`, `kind`, `placeholder?`, `default?`, `required?`, `min?`, `max?` | Label above, hint below, inline danger error with corrective guidance |
| `select` | Dropdown for > 4 options | `id`, `label`, `options[]`, `default?`, `required?` | Accessible native select (≥ 44px touch target) |
| `toggle` | Boolean switch | `id`, `label`, `description?`, `default?` | Clear on/off switch |
| `slider` | Numeric range | `id`, `label`, `min`, `max`, `step?`, `default?`, `unit?` | Live monospace readout; works both in forms and in `intent: "explore"` calculators |
| `rank` | Priority ordering | `id`, `label`, `items[]` (`value`, `label`, `description?`) | Keyboard- and touch-friendly Move Up / Move Down buttons (no drag-only traps) |
| `actions` | Quick-reply / follow-up buttons | `buttons[]`: `{ label, value?, prompt?, style?('primary'\|'ghost'), behavior('submit'\|'prefill') }` | `submit` answers a paused turn; `prefill` fills the composer without pausing or auto-sending |

---

## 5. Tier 2: Safe Reactive State (Zero-JS Live Interactivity)

To make replies genuinely dynamic (sliders driving charts and KPIs, or conditional form inputs) without executing agent JavaScript, `relay-ui` includes a **small, pure, non-`eval` reactive expression engine** (`src/shared/uiExpr.ts`):

- **Capabilities**:
  - `state`: initial scalar state map (numbers, booleans, strings), automatically two-way bound to controls with matching `id`.
  - `computed`: topologically sorted derived values (cycles rejected cleanly).
  - `visibleWhen`: boolean expression on any component to dynamically show/hide conditional fields.
  - `seriesExpr`: bounded declarative range generator (`maxPoints ≤ 200`) so a `chart` redraws smoothly at 60fps as sliders move.
  - Template interpolation: `{{expr}}` inside metric values, deltas, and labels.
- **Strict safety bounds**:
  - Recursive-descent AST parser (~200 lines); **no `eval`, no `new Function`, no JS property/prototype lookup, no regex, no arbitrary loops**.
  - Operators: `+ - * / %`, `== != < <= > >=`, `&& || !`, ternary `?:`.
  - Whitelisted pure functions: `round`, `floor`, `ceil`, `abs`, `min`, `max`, `pow`, `sqrt`, `clamp`, `formatNumber`, `formatPercent`, `len`.
  - Hard caps: 256 chars per expression, ≤ 64 AST nodes, ≤ 200 evaluation steps, `NaN`/`Infinity` rendered safely as `—`.

---

## 6. Tier 3: Sandboxed Interactive Canvas (`relay-html`)

For custom simulations, geometric diagrams, or interactive visual explainers beyond the declarative catalog:

- **Syntax**: inline ```` ```relay-html ```` block (works in Read-Only mode, max **256 KB**) or embedded local file `![Loan Simulator](out/calc.html)` (distinct from `[Open App](out/index.html)` which opens App Preview; max **512 KB**).
- **Strict isolation (`src/web/widget.ts`)**:
  - `<iframe sandbox="allow-scripts" srcdoc="…">` — **no `allow-same-origin`, no `allow-top-navigation`, no `allow-popups`**.
  - Immutable `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:">` injected at the very top of `<head>` (cannot be loosened by later markup).
  - Zero network access; `Origin: null` rejected by `/api/` middleware with no CORS headers.
- **Native theme & resize bridge**:
  - Host pushes active Harness Relay CSS tokens (`--bg`, `--surface`, `--border`, `--text`, `--muted`, `--primary`, `--info`, `--ok`, `--warn`, `--danger`, `--font`, `--mono`, `data-theme`) over `postMessage` so widgets adapt seamlessly to light and dark themes.
  - `ResizeObserver` auto-sizes height up to `min(560px, 65vh)` inline.
  - In-memory `localStorage`/`sessionStorage` shim prevents opaque-origin exceptions.
- **Human-in-the-loop bridge (`window.relay`)**:
  - `relay.prefill(text)` fills and focuses the composer (max 4 KB)—**never auto-sends**.
  - `relay.proposeAnswer(summary, payload?)` renders a **host-owned native confirmation bar** below the iframe so only a real user click sends a message.
  - Top toolbar provides **Expand to panel** (reuses `--preview-width` + `PanelDivider` right side panel and `DialogClose`), **View code**, **Copy**, and **Open in App Preview** for file-backed widgets.

---

## 7. Intelligent Presentation and Streaming Experience

1. **Zero raw-JSON flicker (`withoutUiTail` + `src/shared/uiStream.ts`)**:
   - During streaming, `withoutUiTail()` and `withoutHtmlWidgetTail()` mask unfinished blocks.
   - `parseUiIncremental()` progressively reveals `title` and completed components inside a native card shell with a subtle `LogoSpinner` skeleton row below, avoiding layout thrashing.
   - `relay-html` displays a clean "Preparing interactive view…" card until its closing fence completes, mounting the iframe once.
2. **Tolerant parsing & graceful fallback**:
   - Strips trailing commas and minor fence formatting quirks; unparseable JSON degrades to a standard code block with a calm muted note; unrecognized component types are skipped with a footer count.
3. **Anti-slop briefing discipline (`src/server/prompt.ts`)**:
   - ~25 concise English lines explaining when to use `relay-ui` (≥ 2 options, ≥ 2 structured inputs, > 3-row data/comparisons, multi-angle long briefs), when to use `relay-html` (bespoke interactive visuals only), when to stay plain Markdown (short Q&A, code explanations), and never duplicating `<steps>`, `<secret>`, `<schedule>`, or Outbox cards.
4. **User control**:
   - Starts behind Settings → Advanced → Labs (off by default per Design Language §9.2), graduating to Settings → Appearance ("Interactive replies", on by default).
   - Every `relay-ui` card offers a `⋯` menu with **Plain text view** and **Copy**.

---

## 8. Multi-Agent Orchestration, Pause, Branching, and Sharing

- **Turn post-processing (`orchestrator.ts`)**: `takeUi(msg)` and `takeHtmlWidgets(msg)` run alongside `takeSteps(msg)` and `takeAsk(msg)`. A `ui` part with `asks: true` sets `msg.asked = true` and enters `pauseFor()`.
- **Parallel mode**: uses the exact `askingReplies()` and `StartOptions.answers` mechanism as `StepsCard`—answering one agent resumes it while keeping other asking cards in `later` state until the turn completes.
- **Answer validation & forwarding**: `POST /api/conversations/:id/messages/:messageId/ui-answer` re-validates submitted values against the original `UiSpec`, saves `answer` onto the `ui` part, and sends a user message with a localized human-readable summary plus a `dataBody()`-sanitized `<ui_response>` JSON block. Typing in the composer instead closes the waiting card (`viaText: true`).
- **Teammate context (`forwardText()`)**: forwards a compact `<ui_block>` summary for `relay-ui` and a compact `<html_widget title="…" bytes="…"/>` tag for `relay-html` (never dumping 256 KB of HTML into teammates' context windows).
- **Branching (`branchPause()`)**: clears `answer` on copied `ui` parts so users can pick a different option in the new branch.
- **Sharing (`sharePage.tsx` / `site/share/`)**: `relay-ui` renders statically in the shared HTML page with controls disabled and neutral grey border ("Was waiting for a choice" + "This is a shared copy", never orange `warn`). `relay-html` degrades safely to an inert summary card in shared pages.
- **Search & Copy**: `message_parts.text` and `messageText()` include readable titles, KPIs, table rows, options, and answers.

---

## 9. UI/UX Rules (Design Language v1 Compliance)

- **Vocabulary**: no technical jargon (`Generative UI`, `JSON`, `widget`, `iframe`, `schema`, `agent`, `CLI`) in user-facing UI. Use *Interactive replies*, *Interactive view*, *Expand to panel*, *Plain text*, *Waiting for your choice*.
- **Color discipline**: reserve orange (`--warn #D97706`) strictly for Outbox decision cards and approval requests ("at most one orange focal point per screen"). Waiting `relay-ui` choice cards use `--info` (`#2563EB`) left border; exploratory/display cards use neutral `--surface` + `--border`.
- **Sizing & responsiveness**: touch targets ≥ 44px (`pointer: coarse`), vertical alignment within 1px, zero page-level horizontal scroll from 320px narrow phones to 1280px+ desktops, full light/dark theme parity, keyboard navigation and ARIA roles.
- **All seven UI states** (empty, loading/streaming, partial support, malformed error, offline with `sessionStorage` draft preservation, success, inactive/shared) are explicitly specified and tested.

---

## 10. Security Model and Threat Matrix

| Source | Execution Context | `/api/` Access | Network | Storage | Auto-send / Approve |
| --- | --- | --- | --- | --- | --- |
| App UI | App origin (`:8787`) | Yes | Local / controlled | App storage | User-driven |
| App Preview | Dedicated preview origin (`p-*.localhost`) | No (cross-origin, no CORS, Origin rejected) | Off by default (CSP) | Preview origin | No |
| **`relay-ui` (Tiers 1–2)** | **No agent code executed** (native React + pure AST evaluator) | — | **Never** (`remarkRelay` rules) | Local state + validated answer | **No** (explicit click + server schema check) |
| **`relay-html` (Tier 3)** | **Opaque origin** (`iframe sandbox="allow-scripts" srcdoc`, no `allow-same-origin`) | No (`Origin: null` rejected, no CORS) | **Never** (immutable `<meta>` CSP `default-src 'none'`) | In-memory shim only | **No** (`prefill` only; `proposeAnswer` via host-owned confirmation bar) |

Additional defenses: no `type="password"` / approval / outbox impersonation; strict size/depth/node limits against JSON or rendering DoS; per-iframe random `channelId` + `event.source` verification for `postMessage`; viewport lazy-mounting cap (at most 3 live iframes per chat by default).

---

## 11. Formal Verification (Bend 2 Invariants)

Because Generative UI modifies the turn-pause state machine, answer validation/idempotency, and sandbox bridge boundaries, implementation must add mechanical proofs in `bend/` (`bend/generative_ui.bend`, `LAWS.bend`, `PROOF.bend`) and cross-checks in `test/bend-verify.test.ts`:

1. `explore_ui_never_pauses`: `intent = explore` or display-only `ui` parts never trigger `RunPause`.
2. `ui_answer_requires_waiting_unanswered`: `answerUi` succeeds only when the message is in `askingReplies(pause)`, the run is idle, and the `ui` part is unanswered (409 otherwise).
3. `ui_answer_preserves_other_askers`: answering one agent's `ui` card in parallel mode resumes that agent alone and keeps all other waiting askers in `RunPause`.
4. `branch_clears_waiting_ui_answer`: branching resets recorded `answer` on copied `ui` parts.
5. `widget_bridge_never_auto_sends`: no `relay-html` bridge message (`prefill` / `proposeAnswer`) transitions to a sent user message or starts a turn without an explicit host UI click.
6. `shared_ui_never_warns_or_submits`: shared-page `ui` cards are always read-only and never use `warn` styling.

---

## 12. Data Model, Database, and HTTP API

- **Shared types (`src/shared/types.ts`)**: add `ui` and `html-widget` variants to `MessagePart`, plus `UiSpec`, `UiComponent`, `UiAnswer`, and `UI_LIMITS`.
- **Database (`src/server/db.ts`)**: `ui` and `html-widget` parts persist in the existing `message_parts` table (`data` JSON + searchable `text`). Append one migration adding nullable `messages.ui_reply TEXT` (JSON `{ messageId, partId, values }`) for structured `<ui_response>` forwarding and edit/retry correlation.
- **HTTP API (`src/server/app.ts`)**:
  - `POST /api/conversations/:id/messages/:messageId/ui-answer` — validates `{ partId, values }` against the original `UiSpec`, atomically updates the part, posts the user message, and emits `message` / `conversation` SSE events.
  - `GET /api/conversations/:id/messages/:messageId/widget-file?path=…` — reuses `media.ts` containment checks (blocks `.git`, symlinks outside roots, > 512 KB) and returns `{ html }` as JSON for client-side CSP wrapping into `srcdoc`.

---

## 13. Phased Implementation Roadmap

1. **Phase 1 — Declarative Core (Display + Decision Loop)**: `src/shared/ui.ts`, `takeUi()`, `/ui-answer`, parallel pause/resume, `RelayUi.tsx` (first 8 components: `metrics`, `comparison`, `table`, `tabs`, `callout`, `choice`, `input`/`select`/`toggle`, `actions`), bilingual locales, static share support, Labs toggle, Bend 2 state-machine proofs.
2. **Phase 2 — Live Visuals & Zero-JS Reactive Engine**: `src/shared/uiExpr.ts`, zero-dependency native SVG `RelayUiChart.tsx`, remaining components (`slider`, `rank`, `timeline`, `accordion`, `grid`, `kv`), and `src/shared/uiStream.ts` incremental streaming renderer.
3. **Phase 3 — Sandboxed Interactive Canvas (`relay-html`)**: `src/web/widget.ts` (immutable CSP + theme token bridge + memory storage shim), `HtmlWidget.tsx` (inline card, expand to side panel, host-owned `proposeAnswer` confirmation bar, `prefill`), `/widget-file` endpoint, Bend 2 bridge proof, responsive Chromium/WebKit E2E tests.
4. **Phase 4 — Graduation & Multi-Agent Synthesis**: graduate from Labs to Settings → Appearance (default on), add optional Lead Review comparison cards, and tune built-in starter prompts.

---

## 14. Alternatives Considered and Open Questions

### Alternatives considered

- **MCP Apps / AG-UI as primary protocol**: the 12 real CLIs own inference and act as MCP hosts without forwarding `ui://` resources upward, and AG-UI expects the app to own model streaming. Text-native blocks work across all 12 CLIs with zero adapter changes, while the declarative catalog stays structurally aligned with A2UI.
- **Auto-executing every ```` ```html ```` block**: breaks normal code examples. Dedicated `relay-html` makes intent explicit.
- **`new Function` / Proxy sandbox for reactive expressions**: still runs JS in the host origin with prototype-escape risks. A ~200-line pure AST evaluator eliminates the attack surface completely.
- **Allowing `relay-html` to auto-send messages**: risks runaway loops or prompt-injected turns. `prefill` + host-owned `proposeAnswer` bar keeps the user in full control.

### Open questions

1. **Editing submitted answers**: prefer matching `StepsCard` (locked once submitted; users can edit/resend their reply message or branch from the question to pick a different option).
2. **Coexistence of `<steps>` and a decision `relay-ui` in one reply**: briefing advises picking one; if both appear, both share the same `RunPause` and answering either resumes the agent.
3. **Side-panel handoff with active App Preview**: expanding a `relay-html` widget switches the right side panel without stopping a running App Preview container, allowing one-click return.
4. **Chart export**: consider adding a lightweight "Download SVG / PNG" action to native `chart` cards in Phase 2.

---

## 15. Testing Strategy

All tests run offline:

- `test/ui.test.ts`: `parseUi()`, tolerant fixes, size/count caps, unknown-component skipping, malformed JSON fallback, `validateUiAnswer()`, bilingual `uiAnswerSummary()`, `withoutUiTail()`, and `parseUiIncremental()`.
- `test/ui-expr.test.ts`: operator precedence, whitelisted functions, cycle detection, size/node caps, prototype-access rejection, `NaN`/`Infinity` handling, `seriesExpr` bounds.
- `test/widget.test.ts`: CSP placement (with/without doctype and `<head>`), theme bridge injection, size cap, and `channelId` validation.
- `test/orchestrator-ui.test.ts`: `explore` vs `decide` pause behavior, parallel-mode per-agent resume, text-reply closing, branch answer reset, compact `forwardText()`, and unattended schedules.
- `test/app.test.ts`, `test/store.test.ts`, `test/share.test.ts`, `test/bend-verify.test.ts`: HTTP routes, migration, static share neutralization, and Bend 2 cross-checks.
- `e2e/specs/generative-ui.spec.ts`: fake CLI `e2e:` directives covering streaming skeleton → reveal, sortable/searchable tables, reactive slider → SVG chart updates, decision submit, side-panel canvas expansion, `prefill` non-auto-send, and 320px / 390px / 768px / 1280px light/dark bilingual checks in Chromium & WebKit (with `e2e/README*.md` updated).
