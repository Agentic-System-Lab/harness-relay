import { APP_SERVERS } from './apps';
import type { RecommendedCliSandbox, RecommendedCommandTemplate, RecommendedSkillSource, RelayToolGroup, ScenarioKitId } from './types';

/*
 * Static curated catalog of scenario tool kits, bundled offline skills, official remote HTTPS MCP
 * servers, and built-in Harness Relay app groups.
 *
 * Security & stability invariants (modeled in bend/features.bend and cross-checked in test/bend-verify.test.ts):
 * - Purely static and bundled with this version of Harness Relay: no remote catalog fetch and no
 *   automatic background upgrades.
 * - Bundled skills are pure declarative Markdown (SKILL.md) materialized once on apply; existing
 *   user files are never overwritten. Upstream adaptations come solely from audited MIT/Apache-2.0
 *   repositories pinned to specific commits with all executable scripts and plugin coupling stripped.
 * - Recommended MCP servers are strictly official first-party HTTPS endpoints verified live against
 *   Harness Relay's OAuth 2.1 + PKCE S256 + RFC 7591 DCR flow (no stdio npx/uvx downloads, no
 *   unverified third-party relays). OAuth MCP servers are never handed to agents before sign-in.
 * - When waiting for confirmation (`autoConfirm` off), only user-selected catalog items are applied;
 *   when `autoConfirm` is enabled, valid non-disabled catalog items suggested on the plan are applied
 *   on demand automatically. User-disabled items are never proposed by the lead agent or applied.
 */

export const SCENARIO_KIT_IDS: readonly ScenarioKitId[] = [
  'engineering',
  'product-design',
  'marketing-research',
  'deep-research',
  'data-analytics',
  'finance-legal',
  'investing-research',
  'client-ops',
  'hr-recruiting',
  'game-dev',
  'hardware-design',
  'cybersecurity',
] as const;

export interface RecommendedSkillSpec {
  id: `skill:${string}`;
  kind: 'skill';
  slug: string;
  kits: readonly ScenarioKitId[];
  /** Verified upstream source when adapted from a permissively-licensed repo; omitted for Harness Relay first-party skills. */
  source?: RecommendedSkillSource;
  /** Optional bundled offline zero-dependency Node.js 24 script template saved as a pinned fixed command on user click. */
  commandTemplate?: RecommendedCommandTemplate;
  /** Short English description used by the lead agent when deciding whether to suggest this skill. */
  leadSummary: string;
}

export interface RecommendedMcpSpec {
  id: `mcp:${string}`;
  kind: 'mcp';
  slug: string;
  /** Official first-party HTTPS Streamable HTTP MCP endpoint. */
  url: `https://${string}`;
  /** Official vendor/maintainer name shown in Settings for transparency. */
  officialBy: string;
  auth: 'none' | 'oauth';
  /** For OAuth servers registered in APP_SERVERS so ToolLibrary enforces sign-in before use. */
  app?: keyof typeof APP_SERVERS;
  /** Public read-only server (no mutation tools). */
  readOnly?: true;
  kits: readonly ScenarioKitId[];
  leadSummary: string;
}

export interface RecommendedRelaySpec {
  id: `relay:${RelayToolGroup}`;
  kind: 'relay';
  group: RelayToolGroup;
  /** True when the user must connect an account/vault/CLI before agents can use this group. */
  requiresConnection: boolean;
  kits: readonly ScenarioKitId[];
  leadSummary: string;
}

export interface RecommendedCliSpec {
  id: `cli:${string}`;
  kind: 'cli';
  slug: string;
  /** Exact executable name probed read-only via findOnPath() (never auto-installed or auto-upgraded). */
  binary: string;
  /** Official vendor/maintainer name. */
  officialBy: string;
  /** Official HTTPS installation/documentation URL. */
  docsUrl: `https://${string}`;
  /** Read-only official install command hint displayed to the user (never auto-executed). */
  installHint: string;
  /** Whether the CLI runs inside Harness Relay's sandbox or accesses local devices/daemons/network. */
  sandboxNote: RecommendedCliSandbox;
  kits: readonly ScenarioKitId[];
  leadSummary: string;
}

export type RecommendedToolSpec = RecommendedSkillSpec | RecommendedMcpSpec | RecommendedRelaySpec | RecommendedCliSpec;

export interface ScenarioKitSpec {
  id: ScenarioKitId;
  /** Related use-case slugs from scripts/demo/use-cases/cases.ts. */
  useCases: readonly string[];
  items: readonly RecommendedToolSpec['id'][];
}

/** Curated, security-audited catalog of recommended skills, official HTTPS MCPs, and built-in apps. */
export const RECOMMENDED_TOOLS: readonly RecommendedToolSpec[] = [
  // --- Kit 1: Engineering & Shipping ---
  {
    id: 'skill:root-cause-debug',
    kind: 'skill',
    slug: 'root-cause-debug',
    kits: ['engineering'],
    source: {
      repo: 'obra/superpowers',
      path: 'skills/systematic-debugging/SKILL.md',
      commit: '522986dabe61',
      license: 'MIT',
    },
    leadSummary:
      'Four-phase systematic debugging: reproduce first, trace root cause before patching, and verify fixes with failing-then-passing tests.',
  },
  {
    id: 'skill:verification-before-completion',
    kind: 'skill',
    slug: 'verification-before-completion',
    kits: ['engineering'],
    source: {
      repo: 'obra/superpowers',
      path: 'skills/verification-before-completion/SKILL.md',
      commit: '522986dabe61',
      license: 'MIT',
    },
    commandTemplate: {
      name: 'check-mobile-release',
      fileName: 'check-mobile-release.mjs',
      command: 'node .relay-scripts/check-mobile-release.mjs',
      hosts: [],
      secrets: [],
    },
    leadSummary: 'Require fresh verification command output immediately before claiming any bug fix, test pass, or task is complete.',
  },
  {
    id: 'skill:task-breakdown',
    kind: 'skill',
    slug: 'task-breakdown',
    kits: ['engineering'],
    leadSummary:
      'Decompose complex features, refactors, or multi-part projects into ordered tasks with exact file paths, interface handoffs, migration/refactor guardrails, and verification gates.',
  },
  {
    id: 'skill:code-review',
    kind: 'skill',
    slug: 'code-review',
    kits: ['engineering'],
    source: {
      repo: 'anthropics/knowledge-work-plugins',
      path: 'engineering/skills/code-review/SKILL.md',
      commit: 'f25a35d97b8f',
      license: 'Apache-2.0',
    },
    leadSummary:
      'Structured PR and diff review covering correctness, edge cases, security/trust boundaries, backwards compatibility, and test gaps with severity-ranked file:line findings.',
  },
  {
    id: 'skill:incident-triage',
    kind: 'skill',
    slug: 'incident-triage',
    kits: ['engineering'],
    source: {
      repo: 'anthropics/knowledge-work-plugins',
      path: 'engineering/skills/incident-response/SKILL.md',
      commit: 'f25a35d97b8f',
      license: 'Apache-2.0',
    },
    leadSummary:
      'Structured SEV1-SEV4 incident triage with runbook checks, confidence-calibrated root-cause hypotheses, status updates, and blameless 5-Whys postmortems.',
  },
  {
    id: 'skill:i18n-back-translate',
    kind: 'skill',
    slug: 'i18n-back-translate',
    kits: ['engineering'],
    leadSummary:
      'Delta-only UI localization preserving placeholders, ICU plurals, and RTL/tone constraints, verified via isolated blind back-translation.',
  },

  // --- Kit 2: Product Specs & Prototyping ---
  {
    id: 'skill:interview-to-prd',
    kind: 'skill',
    slug: 'interview-to-prd',
    kits: ['product-design'],
    source: {
      repo: 'anthropics/knowledge-work-plugins',
      path: 'product-management/skills/synthesize-research/SKILL.md',
      commit: 'f25a35d97b8f',
      license: 'Apache-2.0',
    },
    leadSummary:
      'Synthesize user interviews with verbatim quotes into MoSCoW-prioritized PRDs with segment confirmation, acceptance criteria, and assumption challenges.',
  },
  {
    id: 'skill:design-critique',
    kind: 'skill',
    slug: 'design-critique',
    kits: ['product-design'],
    source: {
      repo: 'anthropics/knowledge-work-plugins',
      path: 'design/skills/design-critique/SKILL.md',
      commit: 'f25a35d97b8f',
      license: 'Apache-2.0',
    },
    leadSummary:
      'Five-dimension UX design critique of screenshots, flows, and prototypes covering first impression, usability, visual hierarchy, consistency, and microcopy.',
  },
  {
    id: 'skill:frontend-prototype',
    kind: 'skill',
    slug: 'frontend-prototype',
    kits: ['product-design'],
    source: {
      repo: 'anthropics/skills',
      path: 'skills/frontend-design/SKILL.md',
      commit: 'c82f95bc9d46',
      license: 'Apache-2.0',
    },
    leadSummary: 'Intentional, high-craft frontend visual design and responsive HTML prototyping without generic AI-slop templates.',
  },
  {
    id: 'skill:accessibility-review',
    kind: 'skill',
    slug: 'accessibility-review',
    kits: ['product-design'],
    source: {
      repo: 'anthropics/knowledge-work-plugins',
      path: 'design/skills/accessibility-review/SKILL.md',
      commit: 'f25a35d97b8f',
      license: 'Apache-2.0',
    },
    leadSummary:
      'Run a WCAG 2.1 AA POUR audit covering contrast, keyboard navigation, focus states, touch targets, and screen-reader semantics.',
  },

  // --- Kit 3: Competitive Research & Launch Copy ---
  {
    id: 'skill:competitor-teardown',
    kind: 'skill',
    slug: 'competitor-teardown',
    kits: ['marketing-research'],
    source: {
      repo: 'anthropics/knowledge-work-plugins',
      path: 'marketing/skills/competitive-brief/SKILL.md',
      commit: 'f25a35d97b8f',
      license: 'Apache-2.0',
    },
    leadSummary:
      'Research competitors (pricing, limits, FAQs/fine print) into a source-dated comparison matrix with observed-fact vs inference separation and positioning anchors.',
  },
  {
    id: 'skill:copywriting',
    kind: 'skill',
    slug: 'copywriting',
    kits: ['marketing-research'],
    source: {
      repo: 'coreyhaines31/marketingskills',
      path: 'skills/copywriting/SKILL.md',
      commit: '913b9028f339',
      license: 'MIT',
    },
    leadSummary:
      'Draft 0-to-1 proof-backed landing pages, taglines, and launch posts using the competitor swap test, tone/format constraints, and anti-AI-slop rules.',
  },
  {
    id: 'skill:copy-editing',
    kind: 'skill',
    slug: 'copy-editing',
    kits: ['marketing-research'],
    source: {
      repo: 'coreyhaines31/marketingskills',
      path: 'skills/copy-editing/SKILL.md',
      commit: '913b9028f339',
      license: 'MIT',
    },
    leadSummary:
      'Tighten existing copy via the Seven Sweeps framework or adapt an existing draft for a new channel, persona, tone, and length cap without dropping verified facts.',
  },

  // --- Kit 4: Deep Research & Synthesis ---
  {
    id: 'skill:evidence-synthesis',
    kind: 'skill',
    slug: 'evidence-synthesis',
    kits: ['deep-research'],
    leadSummary:
      'Scope sub-questions and disconfirming searches, then synthesize multi-source literature thematically with inline citations, primary-vs-secondary tags, and evidence grades.',
  },
  {
    id: 'skill:citation-method-audit',
    kind: 'skill',
    slug: 'citation-method-audit',
    kits: ['deep-research'],
    leadSummary:
      'Read-only challenger verification of citations, DOIs, quantitative claims, sample sizes, confounding bias, and generalizability in research syntheses.',
  },
  {
    id: 'skill:decision-brief',
    kind: 'skill',
    slug: 'decision-brief',
    kits: ['deep-research'],
    leadSummary:
      'Distill audited research into a crisp one-page BLUF executive decision brief with org-specific applicability, options/trade-offs, pilot guardrails, and linked sources.',
  },

  // --- Kit 5: Finance & Legal Review ---
  {
    id: 'skill:ledger-reconciliation',
    kind: 'skill',
    slug: 'ledger-reconciliation',
    kits: ['finance-legal'],
    source: {
      repo: 'anthropics/knowledge-work-plugins',
      path: 'finance/skills/reconciliation/SKILL.md',
      commit: 'f25a35d97b8f',
      license: 'Apache-2.0',
    },
    commandTemplate: {
      name: 'reconcile-csv',
      fileName: 'reconcile-csv.mjs',
      command: 'node .relay-scripts/reconcile-csv.mjs',
      hosts: [],
      secrets: [],
    },
    leadSummary:
      'Two-sided bank and GL reconciliation with opening-balance continuity, deterministic math checks, Timing/Adjustments/Investigation taxonomy, aging, and balanced Dr/Cr entries.',
  },
  {
    id: 'skill:variance-analysis',
    kind: 'skill',
    slug: 'variance-analysis',
    kits: ['finance-legal'],
    source: {
      repo: 'anthropics/knowledge-work-plugins',
      path: 'finance/skills/variance-analysis/SKILL.md',
      commit: 'f25a35d97b8f',
      license: 'Apache-2.0',
    },
    leadSummary:
      'Budget-vs-actual and period flux analysis with price/volume/mix, COGS/margin, and headcount decomposition, materiality thresholds, and waterfall bridges.',
  },
  {
    id: 'skill:contract-redline',
    kind: 'skill',
    slug: 'contract-redline',
    kits: ['finance-legal'],
    source: {
      repo: 'anthropics/knowledge-work-plugins',
      path: 'legal/skills/review-contract/SKILL.md',
      commit: 'f25a35d97b8f',
      license: 'Apache-2.0',
    },
    leadSummary:
      'Clause-by-clause commercial contract review (MSA/SaaS/SOW/DPA, not routine standalone NDAs) with GREEN/YELLOW/RED ratings, Tier 1-3 priorities, and minimal-diff redlines.',
  },
  {
    id: 'skill:nda-triage',
    kind: 'skill',
    slug: 'nda-triage',
    kits: ['finance-legal'],
    source: {
      repo: 'anthropics/knowledge-work-plugins',
      path: 'legal/skills/triage-nda/SKILL.md',
      commit: 'f25a35d97b8f',
      license: 'Apache-2.0',
    },
    leadSummary:
      'Standalone ten-point NDA pre-screening (carveouts, survival term, AI/ML rights, hidden non-solicit/non-compete/residuals) rated GREEN, YELLOW, or RED.',
  },

  // --- Kit 6: Client Comms & Operations ---
  {
    id: 'skill:client-call-brief',
    kind: 'skill',
    slug: 'client-call-brief',
    kits: ['client-ops'],
    source: {
      repo: 'anthropics/knowledge-work-plugins',
      path: 'sales/skills/call-prep/SKILL.md',
      commit: 'f25a35d97b8f',
      license: 'Apache-2.0',
    },
    leadSummary:
      'Pre-call executive brief with account snapshot, usage-health trends, prior meeting commitments, attendee profiles, objections, and pricing guardrails.',
  },
  {
    id: 'skill:meeting-followup',
    kind: 'skill',
    slug: 'meeting-followup',
    kits: ['client-ops'],
    source: {
      repo: 'anthropics/knowledge-work-plugins',
      path: 'sales/skills/call-summary/SKILL.md',
      commit: 'f25a35d97b8f',
      license: 'Apache-2.0',
    },
    leadSummary:
      'Turn call notes or transcripts into confirmed decisions, owner/due-date action items, an outbox-gated client recap email, and a concise Slack/Teams internal handoff.',
  },
  {
    id: 'skill:payment-followup',
    kind: 'skill',
    slug: 'payment-followup',
    kits: ['client-ops'],
    leadSummary:
      'Verify recent payment/mail deltas, maintain a per-invoice partial/remaining balance tally, draft outbox-approved reminders, and stop once paid in full or scheduled.',
  },
  {
    id: 'skill:ticket-triage-reply',
    kind: 'skill',
    slug: 'ticket-triage-reply',
    kits: ['client-ops'],
    source: {
      repo: 'anthropics/knowledge-work-plugins',
      path: 'customer-support/skills/ticket-triage/SKILL.md',
      commit: 'f25a35d97b8f',
      license: 'Apache-2.0',
    },
    leadSummary:
      'Classify support tickets (P1–P4), check for duplicates/known issues, route escalations, draft outbox-gated replies, and distill resolved cases into FAQ/KB entries.',
  },
  {
    id: 'skill:daily-weekly-briefing',
    kind: 'skill',
    slug: 'daily-weekly-briefing',
    kits: ['client-ops'],
    source: {
      repo: 'anthropics/knowledge-work-plugins',
      path: 'sales/skills/daily-briefing/SKILL.md',
      commit: 'f25a35d97b8f',
      license: 'Apache-2.0',
    },
    leadSummary:
      'Compile a daily or weekly priority briefing across mail, calendar, and workspace trackers with top blockers, overdue follow-ups, and an ordered action plan.',
  },
  {
    id: 'skill:video-script-storyboard',
    kind: 'skill',
    slug: 'video-script-storyboard',
    kits: ['marketing-research'],
    leadSummary:
      'Write short-form or launch video scripts with a 3-second hook, time-coded visual/VO/caption storyboard table, pacing beats, and 16:9 / 9:16 CTA framing.',
  },
  {
    id: 'skill:video-cut-review',
    kind: 'skill',
    slug: 'video-cut-review',
    kits: ['marketing-research'],
    leadSummary:
      'Produce an edit decision list (EDL) with time-coded cut points, dead-air trims, B-roll/caption safe-zone checks, and platform delivery specs (16:9 & 9:16).',
  },
  {
    id: 'skill:manim-math-animation',
    kind: 'skill',
    slug: 'manim-math-animation',
    kits: ['marketing-research', 'deep-research'],
    source: {
      repo: 'adithya-s-k/manim_skill',
      path: 'skills/manim-composer/SKILL.md',
      commit: 'cef045011722',
      license: 'MIT',
    },
    leadSummary:
      'Plan 3Blue1Brown-style mathematical and technical explainer scenes (scenes.md) and implement/render them locally with Manim Community Edition (manim CLI, MathTex, Axes, ThreeDScene, ValueTracker).',
  },
  {
    id: 'skill:hyperframes-video',
    kind: 'skill',
    slug: 'hyperframes-video',
    kits: ['marketing-research', 'product-design'],
    source: {
      repo: 'heygen-com/hyperframes',
      path: 'skills/hyperframes/SKILL.md',
      commit: '408b524f9279',
      license: 'Apache-2.0',
    },
    leadSummary:
      'Author, validate, preview, and render deterministic HTML/CSS/GSAP videos (product launches, explainers, kinetic typography, charts, and 16:9 / 9:16 social clips) locally with the HyperFrames CLI.',
  },
  {
    id: 'skill:deck-outline',
    kind: 'skill',
    slug: 'deck-outline',
    kits: ['deep-research', 'product-design'],
    leadSummary:
      'Turn research or proposals into a slide-by-slide Pyramid/SCQA deck outline with assertion headlines, visual layout specs, evidence callouts, and speaker notes.',
  },
  {
    id: 'skill:study-feynman-coach',
    kind: 'skill',
    slug: 'study-feynman-coach',
    kits: ['deep-research'],
    leadSummary:
      'Break down papers, books, or codebases via Feynman plain-language analogies, active-recall quizzes, misconception checks, and atomic note cards for Obsidian/Heptabase.',
  },
  {
    id: 'skill:data-exploration',
    kind: 'skill',
    slug: 'data-exploration',
    kits: ['data-analytics'],
    source: {
      repo: 'anthropics/knowledge-work-plugins',
      path: 'data/skills/explore-data/SKILL.md',
      commit: 'f25a35d97b8f',
      license: 'Apache-2.0',
    },
    commandTemplate: {
      name: 'profile-csv',
      fileName: 'profile-csv.mjs',
      command: 'node .relay-scripts/profile-csv.mjs',
      hosts: [],
      secrets: [],
    },
    leadSummary:
      'Profile datasets/CSVs for schema, null rates, duplicates, key cardinality, date coverage, outliers, and cleaning actions before downstream analysis.',
  },
  {
    id: 'skill:sql-query-audit',
    kind: 'skill',
    slug: 'sql-query-audit',
    kits: ['data-analytics'],
    source: {
      repo: 'anthropics/knowledge-work-plugins',
      path: 'data/skills/sql-queries/SKILL.md',
      commit: 'f25a35d97b8f',
      license: 'Apache-2.0',
    },
    leadSummary:
      'Write and audit read-only SQL queries using modular CTEs, checking join fan-out, NULL/timezone traps, partition filters, and aggregation grain correctness.',
  },
  {
    id: 'skill:metric-diagnosis',
    kind: 'skill',
    slug: 'metric-diagnosis',
    kits: ['data-analytics'],
    source: {
      repo: 'anthropics/knowledge-work-plugins',
      path: 'data/skills/statistical-analysis/SKILL.md',
      commit: 'f25a35d97b8f',
      license: 'Apache-2.0',
    },
    leadSummary:
      'Diagnose metric spikes/drops and A/B test results by checking metric definitions, segment mix/Simpson paradox, sample size/power, and practical significance.',
  },
  {
    id: 'skill:earnings-filing-breakdown',
    kind: 'skill',
    slug: 'earnings-filing-breakdown',
    kits: ['investing-research'],
    source: {
      repo: 'anthropics/knowledge-work-plugins',
      path: 'finance/skills/financial-statements/SKILL.md',
      commit: 'f25a35d97b8f',
      license: 'Apache-2.0',
    },
    leadSummary:
      'Deconstruct earnings releases, 10-K/10-Q filings, and call transcripts across income/balance/cash-flow linkages, FCF quality, one-offs, and guidance changes (research only, not financial advice).',
  },
  {
    id: 'skill:investment-memo',
    kind: 'skill',
    slug: 'investment-memo',
    kits: ['investing-research'],
    leadSummary:
      'Build a structured Bull-vs-Bear investment research memo with thesis, valuation sensitivity, key catalysts, independent bear case, and thesis-invalidation triggers (research only, not financial advice).',
  },
  {
    id: 'skill:interview-rubric',
    kind: 'skill',
    slug: 'interview-rubric',
    kits: ['hr-recruiting'],
    source: {
      repo: 'anthropics/knowledge-work-plugins',
      path: 'human-resources/skills/interview-prep/SKILL.md',
      commit: 'f25a35d97b8f',
      license: 'Apache-2.0',
    },
    leadSummary:
      'Design clear job descriptions, competency-mapped behavioral interview questions, 1–4 anchored scoring rubrics, and structured anti-bias debrief templates.',
  },
  {
    id: 'skill:employee-onboarding',
    kind: 'skill',
    slug: 'employee-onboarding',
    kits: ['hr-recruiting'],
    source: {
      repo: 'anthropics/knowledge-work-plugins',
      path: 'human-resources/skills/onboarding/SKILL.md',
      commit: 'f25a35d97b8f',
      license: 'Apache-2.0',
    },
    leadSummary:
      'Create role-specific pre-start, Day 1, Week 1, and 30-60-90 day onboarding plans with key stakeholders, tool access checklists, and milestone check-ins.',
  },
  {
    id: 'skill:performance-review',
    kind: 'skill',
    slug: 'performance-review',
    kits: ['hr-recruiting'],
    source: {
      repo: 'anthropics/knowledge-work-plugins',
      path: 'human-resources/skills/performance-review/SKILL.md',
      commit: 'f25a35d97b8f',
      license: 'Apache-2.0',
    },
    leadSummary:
      'Draft evidence-based self-assessments, manager performance reviews, and calibration briefs grounded in observable outcomes while guarding against recency and halo bias.',
  },

  // --- Kit 10: Game Development & 3D Modeling ---
  {
    id: 'skill:game-design-doc',
    kind: 'skill',
    slug: 'game-design-doc',
    kits: ['game-dev'],
    source: {
      repo: 'gamedev-skills/awesome-gamedev-agent-skills',
      path: 'skills/workflows/game-docs/SKILL.md',
      commit: '70affc740b09',
      license: 'Apache-2.0',
    },
    leadSummary:
      'Draft and maintain a concise one-page GDD, feature design notes, core loop/progression balance tables, and design decision logs synced with code.',
  },
  {
    id: 'skill:game-perf-profiling',
    kind: 'skill',
    slug: 'game-perf-profiling',
    kits: ['game-dev'],
    source: {
      repo: 'gamedev-skills/awesome-gamedev-agent-skills',
      path: 'skills/disciplines/performance-optimization/SKILL.md',
      commit: '70affc740b09',
      license: 'Apache-2.0',
    },
    leadSummary:
      'Diagnose and fix frame-rate drops, hitches, CPU/GPU bottlenecks, draw-call overhead, and GC spikes by frame-budget measurement across Unity, Unreal, Godot, and WebGL.',
  },
  {
    id: 'skill:shader-programming',
    kind: 'skill',
    slug: 'shader-programming',
    kits: ['game-dev'],
    source: {
      repo: 'gamedev-skills/awesome-gamedev-agent-skills',
      path: 'skills/disciplines/shader-programming/SKILL.md',
      commit: '70affc740b09',
      license: 'Apache-2.0',
    },
    leadSummary:
      'Author, port, and review cross-engine GLSL/HLSL/WGSL shaders (dissolve, rim, outline, post-FX) with coordinate-space rigor, branchless math, and mobile precision checks.',
  },
  {
    id: 'skill:3d-retopology-uv',
    kind: 'skill',
    slug: '3d-retopology-uv',
    kits: ['game-dev'],
    source: {
      repo: 'EL4CTEO/blender-skills',
      path: 'skills/blender-retopology-uv/SKILL.md',
      commit: '164b01d081a3',
      license: 'MIT',
    },
    leadSummary:
      'Plan 3D retopology edge flow, joint deformation loops, UV seams, island packing, texel density (px/m), and PBR bake prep while preserving high-poly sources.',
  },
  {
    id: 'skill:3d-asset-export-qa',
    kind: 'skill',
    slug: '3d-asset-export-qa',
    kits: ['game-dev'],
    source: {
      repo: 'EL4CTEO/blender-skills',
      path: 'skills/blender-export-pipelines/SKILL.md',
      commit: '164b01d081a3',
      license: 'MIT',
    },
    commandTemplate: {
      name: 'check-glb',
      fileName: 'check-glb.mjs',
      command: 'node .relay-scripts/check-glb.mjs',
      hosts: [],
      secrets: [],
    },
    leadSummary:
      'Verify glTF/GLB, FBX, and USD 3D exports for Unity, Unreal, Godot, Roblox, and WebGL—checking axes, scale, pivots, normals, skeletal rigs, morph targets, and round-trip re-import.',
  },
  {
    id: 'skill:data-pipeline-modeling',
    kind: 'skill',
    slug: 'data-pipeline-modeling',
    kits: ['data-analytics'],
    leadSummary:
      'Design idempotent ELT/ETL pipelines and Bronze/Silver/Gold warehouse models (dbt/SQL) with schema contracts, partitioning, backfill safety, and data freshness checks.',
  },
  {
    id: 'skill:ml-experiment-design',
    kind: 'skill',
    slug: 'ml-experiment-design',
    kits: ['data-analytics'],
    leadSummary:
      'Plan leak-free ML/AI modeling experiments with proper train/val/test splits, strong baselines first, feature hygiene, calibration/error analysis, and reproducible tracking.',
  },
  {
    id: 'skill:llm-eval-benchmark',
    kind: 'skill',
    slug: 'llm-eval-benchmark',
    kits: ['data-analytics'],
    leadSummary:
      'Build reproducible LLM/agent evaluation benchmarks: golden datasets, deterministic & rubric grading, cost/latency/quality Pareto tradeoffs, and prompt/model regression gates.',
  },
  {
    id: 'skill:pcb-schematic-layout-review',
    kind: 'skill',
    slug: 'pcb-schematic-layout-review',
    kits: ['hardware-design'],
    source: {
      repo: 'IxTechCrypto/kicad-skills',
      path: 'skills/pcb-routing-best-practices/SKILL.md',
      commit: 'f187be5cc48ae8f5fcb48d21591500f1bf2a4046',
      license: 'MIT',
    },
    leadSummary:
      'Review KiCad/EDA schematics and PCB layouts for power/ground return paths, decoupling, RF/mechanical keepouts, high-speed differential routing, and DFM clearance rules.',
  },
  {
    id: 'skill:bom-gerber-fab-check',
    kind: 'skill',
    slug: 'bom-gerber-fab-check',
    kits: ['hardware-design'],
    commandTemplate: {
      name: 'check-bom-gerber',
      fileName: 'check-bom-gerber.mjs',
      command: 'node .relay-scripts/check-bom-gerber.mjs',
      hosts: [],
      secrets: [],
    },
    leadSummary:
      'Audit CSV BOMs (MPN, footprint, quantity, duplicates, DNP) and Gerber/Excellon fabrication files before releasing a PCB revision to manufacturing.',
  },
  {
    id: 'skill:embedded-firmware-bringup',
    kind: 'skill',
    slug: 'embedded-firmware-bringup',
    kits: ['hardware-design'],
    source: {
      repo: 'full-stack-skills/firmware-skills',
      path: 'skills/fw-core/SKILL.md',
      commit: '1bac1a62ce39e5ba9d2fb3fc830647272b6a5750',
      license: 'Apache-2.0',
    },
    leadSummary:
      'Guide embedded MCU bring-up (ESP32, STM32, nRF, RP2040), peripheral drivers (I2C/SPI/UART/DMA), RTOS/ISR safety, OTA/secure boot checks, and hardware-in-the-loop release gates.',
  },
  {
    id: 'skill:rtl-fpga-verification',
    kind: 'skill',
    slug: 'rtl-fpga-verification',
    kits: ['hardware-design'],
    leadSummary:
      'Audit synthesizable Verilog/SystemVerilog RTL for synchronous FSMs, clock-domain crossing (CDC) safety, reset hygiene, timing constraints, and self-checking simulation testbenches.',
  },

  // --- Kit 12: Cybersecurity & AppSec ---
  {
    id: 'skill:threat-modeling',
    kind: 'skill',
    slug: 'threat-modeling',
    kits: ['cybersecurity'],
    leadSummary:
      'Map system trust boundaries, data flows, and STRIDE threats (including authN/authZ bypass, SSRF, and AI prompt/tool injection) with risk-ranked mitigations and verification checks before shipping.',
  },
  {
    id: 'skill:appsec-audit',
    kind: 'skill',
    slug: 'appsec-audit',
    kits: ['cybersecurity'],
    leadSummary:
      'White-box OWASP/ASVS application security audit covering access control, injection, SSRF, path/symlink traversal, auth/session/OAuth flaws, crypto hygiene, and severity-ranked file:line fixes.',
  },
  {
    id: 'skill:supply-chain-secret-audit',
    kind: 'skill',
    slug: 'supply-chain-secret-audit',
    kits: ['cybersecurity'],
    commandTemplate: {
      name: 'check-security-hygiene',
      fileName: 'check-security-hygiene.mjs',
      command: 'node .relay-scripts/check-security-hygiene.mjs',
      hosts: [],
      secrets: [],
    },
    leadSummary:
      'Audit dependency lockfiles, CVE reachability, SBOMs, CI/GitHub Actions pinning, and leaked credential hygiene with safe masked reporting and rotate-first remediation.',
  },
  {
    id: 'skill:security-incident-response',
    kind: 'skill',
    slug: 'security-incident-response',
    kits: ['cybersecurity'],
    leadSummary:
      'Defensive NIST PICERL security incident response: preserve evidence, correlate UTC IoC timelines, scope identity/data blast radius, rotate compromised secrets, and draft outbox-gated advisories.',
  },
  {
    id: 'skill:cloud-iac-hardening',
    kind: 'skill',
    slug: 'cloud-iac-hardening',
    kits: ['cybersecurity'],
    leadSummary:
      'Audit Terraform/OpenTofu, Kubernetes, Dockerfiles, reverse proxies, and IAM policies for least-privilege access, non-root hardened containers, network exposure, TLS, and secret isolation.',
  },
  {
    id: 'skill:llm-agent-security',
    kind: 'skill',
    slug: 'llm-agent-security',
    kits: ['cybersecurity'],
    leadSummary:
      'Audit LLM apps and AI agents against OWASP LLM/Agentic risks: prompt/indirect injection boundaries, MCP & tool least privilege, confused-deputy guards, memory/RAG tenant isolation, and authorized red-team eval gates.',
  },
  {
    id: 'skill:vuln-triage-remediation',
    kind: 'skill',
    slug: 'vuln-triage-remediation',
    kits: ['cybersecurity'],
    leadSummary:
      'Triage SARIF/SAST/Trivy outputs, pentest findings, and bug-bounty/VDP reports: filter false positives, verify reachability, prioritize by CVSS and blast radius, ship minimal-diff patches with regression tests, and draft coordinated advisories.',
  },
  {
    id: 'skill:security-compliance-evidence',
    kind: 'skill',
    slug: 'security-compliance-evidence',
    kits: ['cybersecurity'],
    leadSummary:
      'Map verified codebase, IaC, and operational controls to SOC 2, ISO 27001, and NIST CSF 2.0, answer customer security questionnaires strictly from workspace evidence without over-claiming, and build audit gap-remediation plans.',
  },

  // --- Official first-party Remote HTTPS MCP Servers (live-verified DCR/no-auth, no runtime package downloads) ---
  {
    id: 'mcp:context7',
    kind: 'mcp',
    slug: 'context7',
    url: 'https://mcp.context7.com/mcp',
    officialBy: 'Upstash',
    auth: 'none',
    readOnly: true,
    kits: ['engineering', 'data-analytics', 'game-dev', 'hardware-design', 'cybersecurity'],
    leadSummary: 'Official Upstash Context7 read-only HTTPS MCP for up-to-date library and framework documentation.',
  },
  {
    id: 'mcp:deepwiki',
    kind: 'mcp',
    slug: 'deepwiki',
    url: 'https://mcp.deepwiki.com/mcp',
    officialBy: 'Cognition',
    auth: 'none',
    readOnly: true,
    kits: ['engineering', 'deep-research', 'data-analytics', 'game-dev', 'hardware-design', 'cybersecurity'],
    leadSummary: 'Official DeepWiki read-only HTTPS MCP for exploring public GitHub repository architecture and docs.',
  },
  {
    id: 'mcp:huggingface',
    kind: 'mcp',
    slug: 'huggingface',
    url: 'https://huggingface.co/mcp?bouquet=files',
    officialBy: 'Hugging Face',
    auth: 'none',
    readOnly: true,
    kits: ['deep-research', 'data-analytics', 'game-dev'],
    leadSummary: 'Official Hugging Face read-only HTTPS MCP for searching AI papers, models, datasets, and Hub documentation.',
  },
  {
    id: 'mcp:microsoft-learn',
    kind: 'mcp',
    slug: 'microsoft-learn',
    url: 'https://learn.microsoft.com/api/mcp',
    officialBy: 'Microsoft',
    auth: 'none',
    readOnly: true,
    kits: ['deep-research', 'engineering', 'game-dev', 'cybersecurity'],
    leadSummary: 'Official Microsoft Learn read-only HTTPS MCP for searching official Azure, TypeScript, .NET, and developer docs.',
  },
  {
    id: 'mcp:coingecko',
    kind: 'mcp',
    slug: 'coingecko',
    url: 'https://mcp.api.coingecko.com/mcp',
    officialBy: 'CoinGecko',
    auth: 'none',
    readOnly: true,
    kits: ['investing-research'],
    leadSummary:
      'Official CoinGecko read-only HTTPS MCP for public crypto prices, market caps, and historical market data (no key required).',
  },
  {
    id: 'mcp:microchip',
    kind: 'mcp',
    slug: 'microchip',
    url: 'https://api.microchip.com/mcp/resources',
    officialBy: 'Microchip',
    auth: 'none',
    readOnly: true,
    kits: ['hardware-design'],
    leadSummary:
      'Official Microchip read-only HTTPS MCP for MCU/MPU/analog/FPGA parametric specs, inventory, lead times, and compliance data.',
  },
  {
    id: 'mcp:autodesk',
    kind: 'mcp',
    slug: 'autodesk',
    url: 'https://developer.api.autodesk.com/knowledge/public/v1/mcp',
    officialBy: 'Autodesk',
    auth: 'none',
    readOnly: true,
    kits: ['hardware-design'],
    leadSummary:
      'Official Autodesk read-only HTTPS MCP for searching official CAD/CAE product documentation across Fusion, AutoCAD, Inventor, and Eagle.',
  },
  {
    id: 'mcp:openalex',
    kind: 'mcp',
    slug: 'openalex',
    url: APP_SERVERS.openalex,
    officialBy: 'OpenAlex',
    auth: 'oauth',
    app: 'openalex',
    kits: ['deep-research'],
    leadSummary: 'Official OpenAlex OAuth MCP for querying 250M+ cross-disciplinary scholarly works, DOIs, and citation graphs.',
  },
  {
    id: 'mcp:sentry',
    kind: 'mcp',
    slug: 'sentry',
    url: APP_SERVERS.sentry,
    officialBy: 'Sentry',
    auth: 'oauth',
    app: 'sentry',
    kits: ['engineering', 'game-dev', 'cybersecurity'],
    leadSummary:
      'Official Sentry OAuth MCP for inspecting production errors, stack traces, and issues (uses provider OAuth permissions, not outbox-gated).',
  },
  {
    id: 'mcp:linear',
    kind: 'mcp',
    slug: 'linear',
    url: APP_SERVERS.linear,
    officialBy: 'Linear',
    auth: 'oauth',
    app: 'linear',
    kits: ['engineering', 'product-design', 'game-dev', 'cybersecurity'],
    leadSummary:
      'Official Linear OAuth MCP for reading and managing issues, projects, and cycles (uses provider OAuth permissions, not outbox-gated).',
  },
  {
    id: 'mcp:notion',
    kind: 'mcp',
    slug: 'notion',
    url: APP_SERVERS.notion,
    officialBy: 'Notion',
    auth: 'oauth',
    app: 'notion',
    kits: [
      'product-design',
      'marketing-research',
      'deep-research',
      'data-analytics',
      'finance-legal',
      'investing-research',
      'client-ops',
      'hr-recruiting',
      'cybersecurity',
    ],
    leadSummary:
      'Official Notion OAuth MCP for workspace docs, specs, playbooks, and trackers (uses provider OAuth permissions, not outbox-gated; do not send local confidential docs there).',
  },
  {
    id: 'mcp:heptabase',
    kind: 'mcp',
    slug: 'heptabase',
    url: APP_SERVERS.heptabase,
    officialBy: 'Heptabase',
    auth: 'oauth',
    app: 'heptabase',
    kits: ['deep-research', 'investing-research'],
    leadSummary: 'Official Heptabase OAuth MCP for whiteboards and research cards (paid Heptabase plan; uses provider OAuth permissions).',
  },
  {
    id: 'mcp:figma',
    kind: 'mcp',
    slug: 'figma',
    url: APP_SERVERS.figma,
    officialBy: 'Figma',
    auth: 'oauth',
    app: 'figma',
    kits: ['product-design', 'engineering', 'game-dev'],
    leadSummary:
      'Official Figma OAuth MCP for inspecting design frames, tokens, components, and Dev Mode specs (uses Figma OAuth permissions).',
  },
  {
    id: 'mcp:vercel',
    kind: 'mcp',
    slug: 'vercel',
    url: APP_SERVERS.vercel,
    officialBy: 'Vercel',
    auth: 'oauth',
    app: 'vercel',
    kits: ['engineering'],
    leadSummary: 'Official Vercel OAuth MCP for checking projects, deployments, and build logs (uses Vercel OAuth permissions).',
  },
  {
    id: 'mcp:datadog',
    kind: 'mcp',
    slug: 'datadog',
    url: APP_SERVERS.datadog,
    officialBy: 'Datadog',
    auth: 'oauth',
    app: 'datadog',
    kits: ['engineering', 'cybersecurity'],
    leadSummary:
      'Official Datadog OAuth MCP for investigating logs, metrics, monitors, and production incidents (uses Datadog OAuth permissions).',
  },
  {
    id: 'mcp:atlassian',
    kind: 'mcp',
    slug: 'atlassian',
    url: APP_SERVERS.atlassian,
    officialBy: 'Atlassian',
    auth: 'oauth',
    app: 'atlassian',
    kits: ['engineering', 'product-design', 'client-ops', 'cybersecurity'],
    leadSummary:
      'Official Atlassian OAuth MCP for Jira issues, Confluence docs, and Bitbucket/JSM (broad provider OAuth permissions, not outbox-gated).',
  },
  {
    id: 'mcp:gitlab',
    kind: 'mcp',
    slug: 'gitlab',
    url: APP_SERVERS.gitlab,
    officialBy: 'GitLab',
    auth: 'oauth',
    app: 'gitlab',
    kits: ['engineering', 'cybersecurity'],
    leadSummary: 'Official GitLab OAuth MCP for inspecting merge requests, issues, and pipelines (uses GitLab OAuth permissions).',
  },
  {
    id: 'mcp:cloudflare',
    kind: 'mcp',
    slug: 'cloudflare',
    url: APP_SERVERS.cloudflare,
    officialBy: 'Cloudflare',
    auth: 'oauth',
    app: 'cloudflare',
    kits: ['engineering', 'cybersecurity'],
    leadSummary:
      'Official Cloudflare OAuth MCP for inspecting Workers, account resources, and documentation (uses Cloudflare OAuth permissions).',
  },
  {
    id: 'mcp:miro',
    kind: 'mcp',
    slug: 'miro',
    url: APP_SERVERS.miro,
    officialBy: 'Miro',
    auth: 'oauth',
    app: 'miro',
    kits: ['product-design'],
    leadSummary: 'Official Miro OAuth MCP for reading and updating product discovery boards and diagrams (uses Miro OAuth permissions).',
  },
  {
    id: 'mcp:canva',
    kind: 'mcp',
    slug: 'canva',
    url: APP_SERVERS.canva,
    officialBy: 'Canva',
    auth: 'oauth',
    app: 'canva',
    kits: ['marketing-research', 'product-design'],
    leadSummary:
      'Official Canva OAuth MCP for searching brand templates, campaign visuals, and presentation designs (uses Canva OAuth permissions).',
  },
  {
    id: 'mcp:webflow',
    kind: 'mcp',
    slug: 'webflow',
    url: APP_SERVERS.webflow,
    officialBy: 'Webflow',
    auth: 'oauth',
    app: 'webflow',
    kits: ['marketing-research'],
    leadSummary: 'Official Webflow OAuth MCP for inspecting and managing site pages and CMS collections (not outbox-gated).',
  },
  {
    id: 'mcp:semrush',
    kind: 'mcp',
    slug: 'semrush',
    url: APP_SERVERS.semrush,
    officialBy: 'Semrush',
    auth: 'oauth',
    app: 'semrush',
    kits: ['marketing-research'],
    leadSummary: 'Official Semrush OAuth MCP for SEO keyword research, domain visibility, and competitor analysis (requires Semrush plan).',
  },
  {
    id: 'mcp:posthog',
    kind: 'mcp',
    slug: 'posthog',
    url: APP_SERVERS.posthog,
    officialBy: 'PostHog',
    auth: 'oauth',
    app: 'posthog',
    kits: ['data-analytics', 'product-design'],
    leadSummary: 'Official PostHog OAuth MCP for querying product analytics, HogQL, funnels, feature flags, and experiments.',
  },
  {
    id: 'mcp:mixpanel',
    kind: 'mcp',
    slug: 'mixpanel',
    url: APP_SERVERS.mixpanel,
    officialBy: 'Mixpanel',
    auth: 'oauth',
    app: 'mixpanel',
    kits: ['data-analytics'],
    leadSummary: 'Official Mixpanel OAuth MCP for querying funnels, retention, segmentation, and cohorts.',
  },
  {
    id: 'mcp:amplitude',
    kind: 'mcp',
    slug: 'amplitude',
    url: APP_SERVERS.amplitude,
    officialBy: 'Amplitude',
    auth: 'oauth',
    app: 'amplitude',
    kits: ['data-analytics'],
    leadSummary: 'Official Amplitude OAuth MCP for product analytics charts, funnels, cohorts, and experiment metrics.',
  },
  {
    id: 'mcp:motherduck',
    kind: 'mcp',
    slug: 'motherduck',
    url: APP_SERVERS.motherduck,
    officialBy: 'MotherDuck',
    auth: 'oauth',
    app: 'motherduck',
    kits: ['data-analytics'],
    leadSummary: 'Official MotherDuck OAuth MCP for querying cloud DuckDB databases and schemas.',
  },
  {
    id: 'mcp:hex',
    kind: 'mcp',
    slug: 'hex',
    url: APP_SERVERS.hex,
    officialBy: 'Hex',
    auth: 'oauth',
    app: 'hex',
    kits: ['data-analytics'],
    leadSummary: 'Official Hex OAuth MCP for exploring BI notebooks, published data apps, and workspace analyses.',
  },
  {
    id: 'mcp:stripe',
    kind: 'mcp',
    slug: 'stripe',
    url: APP_SERVERS.stripe,
    officialBy: 'Stripe',
    auth: 'oauth',
    app: 'stripe',
    kits: ['finance-legal', 'client-ops'],
    leadSummary:
      'Official Stripe OAuth MCP for invoices, customers, subscriptions, and balance reconciliation (not outbox-gated; grant read-only or least-privilege permissions when signing in).',
  },
  {
    id: 'mcp:quartr',
    kind: 'mcp',
    slug: 'quartr',
    url: APP_SERVERS.quartr,
    officialBy: 'Quartr',
    auth: 'oauth',
    app: 'quartr',
    kits: ['investing-research'],
    leadSummary: 'Official Quartr OAuth MCP for earnings call transcripts, investor slide decks, and company filings.',
  },
  {
    id: 'mcp:morningstar',
    kind: 'mcp',
    slug: 'morningstar',
    url: APP_SERVERS.morningstar,
    officialBy: 'Morningstar',
    auth: 'oauth',
    app: 'morningstar',
    kits: ['investing-research'],
    leadSummary: 'Official Morningstar OAuth MCP for equity, ETF, mutual fund data, and analyst research (licensed Morningstar account).',
  },
  {
    id: 'mcp:factset',
    kind: 'mcp',
    slug: 'factset',
    url: APP_SERVERS.factset,
    officialBy: 'FactSet',
    auth: 'oauth',
    app: 'factset',
    kits: ['investing-research'],
    leadSummary:
      'Official FactSet OAuth MCP for institutional financial fundamentals, consensus estimates, and market data (licensed account).',
  },
  {
    id: 'mcp:pitchbook',
    kind: 'mcp',
    slug: 'pitchbook',
    url: APP_SERVERS.pitchbook,
    officialBy: 'PitchBook',
    auth: 'oauth',
    app: 'pitchbook',
    kits: ['investing-research'],
    leadSummary: 'Official PitchBook OAuth MCP for private market deals, VC/PE valuations, and company profiles (licensed account).',
  },
  {
    id: 'mcp:granola',
    kind: 'mcp',
    slug: 'granola',
    url: APP_SERVERS.granola,
    officialBy: 'Granola',
    auth: 'oauth',
    app: 'granola',
    kits: ['client-ops', 'hr-recruiting'],
    leadSummary: 'Official Granola OAuth MCP for querying meeting notes, interview notes, and call transcripts.',
  },
  {
    id: 'mcp:fireflies',
    kind: 'mcp',
    slug: 'fireflies',
    url: APP_SERVERS.fireflies,
    officialBy: 'Fireflies.ai',
    auth: 'oauth',
    app: 'fireflies',
    kits: ['client-ops'],
    leadSummary: 'Official Fireflies.ai OAuth MCP for searching recorded meeting transcripts and summaries.',
  },
  {
    id: 'mcp:intercom',
    kind: 'mcp',
    slug: 'intercom',
    url: APP_SERVERS.intercom,
    officialBy: 'Intercom',
    auth: 'oauth',
    app: 'intercom',
    kits: ['client-ops'],
    leadSummary:
      'Official Intercom OAuth MCP for support conversations, tickets, and customer context (not outbox-gated; review replies before sending).',
  },
  {
    id: 'mcp:calendly',
    kind: 'mcp',
    slug: 'calendly',
    url: APP_SERVERS.calendly,
    officialBy: 'Calendly',
    auth: 'oauth',
    app: 'calendly',
    kits: ['client-ops', 'hr-recruiting'],
    leadSummary: 'Official Calendly OAuth MCP for checking scheduled meetings, interview slots, and availability.',
  },
  {
    id: 'mcp:airtable',
    kind: 'mcp',
    slug: 'airtable',
    url: APP_SERVERS.airtable,
    officialBy: 'Airtable',
    auth: 'oauth',
    app: 'airtable',
    kits: ['client-ops', 'data-analytics'],
    leadSummary: 'Official Airtable OAuth MCP for reading and updating structured bases, trackers, and tables (not outbox-gated).',
  },
  {
    id: 'mcp:monday',
    kind: 'mcp',
    slug: 'monday',
    url: APP_SERVERS.monday,
    officialBy: 'monday.com',
    auth: 'oauth',
    app: 'monday',
    kits: ['client-ops'],
    leadSummary: 'Official monday.com OAuth MCP for reading and managing project boards, items, and status updates.',
  },
  {
    id: 'mcp:clickup',
    kind: 'mcp',
    slug: 'clickup',
    url: APP_SERVERS.clickup,
    officialBy: 'ClickUp',
    auth: 'oauth',
    app: 'clickup',
    kits: ['client-ops'],
    leadSummary: 'Official ClickUp OAuth MCP for searching tasks, lists, docs, and workspace trackers.',
  },
  {
    id: 'mcp:meshy',
    kind: 'mcp',
    slug: 'meshy',
    url: APP_SERVERS.meshy,
    officialBy: 'Meshy',
    auth: 'oauth',
    app: 'meshy',
    kits: ['game-dev'],
    leadSummary:
      'Official Meshy OAuth MCP for generating, retopologizing, and PBR-texturing 3D models from text or images (generation uses account credits; confirm before starting paid jobs).',
  },
  {
    id: 'mcp:tripo3d',
    kind: 'mcp',
    slug: 'tripo3d',
    url: APP_SERVERS.tripo3d,
    officialBy: 'Tripo3D',
    auth: 'oauth',
    app: 'tripo3d',
    kits: ['game-dev'],
    leadSummary:
      'Official Tripo3D OAuth MCP for generating, editing, rigging, and downloading 3D game assets (uses account credits and includes canvas delete; confirm before spending or deleting).',
  },
  {
    id: 'mcp:spline',
    kind: 'mcp',
    slug: 'spline',
    url: APP_SERVERS.spline,
    officialBy: 'Spline',
    auth: 'oauth',
    app: 'spline',
    kits: ['game-dev'],
    leadSummary: 'Official Spline OAuth MCP for reading and editing interactive 3D scenes, objects, and materials.',
  },
  {
    id: 'mcp:scenario',
    kind: 'mcp',
    slug: 'scenario',
    url: APP_SERVERS.scenario,
    officialBy: 'Scenario',
    auth: 'oauth',
    app: 'scenario',
    kits: ['game-dev'],
    leadSummary:
      'Official Scenario OAuth MCP for style-consistent game art, textures, sprites, skyboxes, and 3D assets (generation uses account credits; confirm before running jobs).',
  },
  {
    id: 'mcp:expo',
    kind: 'mcp',
    slug: 'expo',
    url: APP_SERVERS.expo,
    officialBy: 'Expo',
    auth: 'oauth',
    app: 'expo',
    kits: ['engineering'],
    leadSummary:
      'Official Expo OAuth MCP for React Native iOS/Android EAS builds, TestFlight/Google Play publishing workflows, and mobile diagnostics (not outbox-gated; confirm before triggering builds or submissions).',
  },
  {
    id: 'mcp:browserstack',
    kind: 'mcp',
    slug: 'browserstack',
    url: APP_SERVERS.browserstack,
    officialBy: 'BrowserStack',
    auth: 'oauth',
    app: 'browserstack',
    kits: ['engineering'],
    leadSummary:
      'Official BrowserStack OAuth MCP for real iOS/Android device app debugging, test sessions, screenshots, and device logs (uses BrowserStack OAuth permissions).',
  },
  {
    id: 'mcp:revenuecat',
    kind: 'mcp',
    slug: 'revenuecat',
    url: APP_SERVERS.revenuecat,
    officialBy: 'RevenueCat',
    auth: 'oauth',
    app: 'revenuecat',
    kits: ['engineering'],
    leadSummary:
      'Official RevenueCat OAuth MCP for debugging iOS App Store / Google Play in-app purchases, subscriptions, entitlements, and offerings (not outbox-gated).',
  },
  {
    id: 'mcp:launchdarkly',
    kind: 'mcp',
    slug: 'launchdarkly',
    url: APP_SERVERS.launchdarkly,
    officialBy: 'LaunchDarkly',
    auth: 'oauth',
    app: 'launchdarkly',
    kits: ['engineering'],
    leadSummary:
      'Official LaunchDarkly OAuth MCP for inspecting and managing mobile/web feature flags and staged rollouts (not outbox-gated; confirm before changing live flags).',
  },
  {
    id: 'mcp:espressif',
    kind: 'mcp',
    slug: 'espressif',
    url: APP_SERVERS.espressif,
    officialBy: 'Espressif',
    auth: 'oauth',
    app: 'espressif',
    kits: ['hardware-design'],
    leadSummary: 'Official Espressif OAuth MCP for searching ESP32 hardware docs, ESP-IDF APIs, Arduino-ESP32, and ESP-AT references.',
  },
  {
    id: 'mcp:nordic',
    kind: 'mcp',
    slug: 'nordic',
    url: APP_SERVERS.nordic,
    officialBy: 'Nordic Semiconductor',
    auth: 'oauth',
    app: 'nordic',
    kits: ['hardware-design'],
    leadSummary:
      'Official Nordic Semiconductor OAuth MCP for nRF Connect SDK (Zephyr), BLE/Matter/Thread SoC specs, DevAcademy, and DevZone Q&A.',
  },
  {
    id: 'mcp:neon',
    kind: 'mcp',
    slug: 'neon',
    url: APP_SERVERS.neon,
    officialBy: 'Neon',
    auth: 'oauth',
    app: 'neon',
    kits: ['data-analytics', 'engineering'],
    leadSummary:
      'Official Neon OAuth MCP for serverless Postgres branches, schema inspection, read-only SQL queries, and database migrations.',
  },
  {
    id: 'mcp:supabase',
    kind: 'mcp',
    slug: 'supabase',
    url: APP_SERVERS.supabase,
    officialBy: 'Supabase',
    auth: 'oauth',
    app: 'supabase',
    kits: ['data-analytics', 'engineering'],
    leadSummary:
      'Official Supabase OAuth MCP for Postgres schemas, SQL/pgvector queries, logs, and Edge Functions (not outbox-gated; confirm before schema writes).',
  },
  {
    id: 'mcp:prisma',
    kind: 'mcp',
    slug: 'prisma',
    url: APP_SERVERS.prisma,
    officialBy: 'Prisma',
    auth: 'oauth',
    app: 'prisma',
    kits: ['data-analytics', 'engineering'],
    leadSummary: 'Official Prisma OAuth MCP for Prisma Postgres databases, schema modeling, and migration inspection.',
  },
  {
    id: 'mcp:dagster',
    kind: 'mcp',
    slug: 'dagster',
    url: APP_SERVERS.dagster,
    officialBy: 'Dagster',
    auth: 'oauth',
    app: 'dagster',
    kits: ['data-analytics'],
    leadSummary: 'Official Dagster+ OAuth MCP for inspecting data pipeline assets, lineage graphs, materializations, and run logs.',
  },
  {
    id: 'mcp:greenhouse',
    kind: 'mcp',
    slug: 'greenhouse',
    url: APP_SERVERS.greenhouse,
    officialBy: 'Greenhouse',
    auth: 'oauth',
    app: 'greenhouse',
    kits: ['hr-recruiting'],
    leadSummary: 'Official Greenhouse OAuth MCP for recruiting jobs, candidate stages, interview scorecards, and hiring pipelines.',
  },
  {
    id: 'mcp:ramp',
    kind: 'mcp',
    slug: 'ramp',
    url: APP_SERVERS.ramp,
    officialBy: 'Ramp',
    auth: 'oauth',
    app: 'ramp',
    kits: ['finance-legal'],
    leadSummary: 'Official Ramp OAuth MCP for inspecting corporate expenses, vendor bills, receipts, and spend reconciliation.',
  },
  {
    id: 'mcp:mercury',
    kind: 'mcp',
    slug: 'mercury',
    url: APP_SERVERS.mercury,
    officialBy: 'Mercury',
    auth: 'oauth',
    app: 'mercury',
    kits: ['finance-legal'],
    leadSummary: 'Official Mercury OAuth MCP for reviewing business bank account balances, statements, and transaction reconciliation.',
  },
  {
    id: 'mcp:paypal',
    kind: 'mcp',
    slug: 'paypal',
    url: APP_SERVERS.paypal,
    officialBy: 'PayPal',
    auth: 'oauth',
    app: 'paypal',
    kits: ['finance-legal', 'client-ops'],
    leadSummary: 'Official PayPal OAuth MCP for inspecting invoices, orders, transactions, and payment reconciliation.',
  },
  {
    id: 'mcp:square',
    kind: 'mcp',
    slug: 'square',
    url: APP_SERVERS.square,
    officialBy: 'Square',
    auth: 'oauth',
    app: 'square',
    kits: ['client-ops'],
    leadSummary: 'Official Square OAuth MCP for customer records, orders, invoices, and merchant payment operations.',
  },
  {
    id: 'mcp:klaviyo',
    kind: 'mcp',
    slug: 'klaviyo',
    url: APP_SERVERS.klaviyo,
    officialBy: 'Klaviyo',
    auth: 'oauth',
    app: 'klaviyo',
    kits: ['marketing-research'],
    leadSummary: 'Official Klaviyo OAuth MCP for email/SMS campaign metrics, lifecycle flows, audience segments, and templates.',
  },
  {
    id: 'mcp:mux',
    kind: 'mcp',
    slug: 'mux',
    url: APP_SERVERS.mux,
    officialBy: 'Mux',
    auth: 'oauth',
    app: 'mux',
    kits: ['marketing-research'],
    leadSummary: 'Official Mux OAuth MCP for video assets, playback IDs, captions/tracks, and streaming engagement analytics.',
  },
  {
    id: 'mcp:sanity',
    kind: 'mcp',
    slug: 'sanity',
    url: APP_SERVERS.sanity,
    officialBy: 'Sanity',
    auth: 'oauth',
    app: 'sanity',
    kits: ['marketing-research'],
    leadSummary: 'Official Sanity OAuth MCP for querying and editing structured headless CMS documents, schemas, and releases.',
  },
  {
    id: 'mcp:framer',
    kind: 'mcp',
    slug: 'framer',
    url: APP_SERVERS.framer,
    officialBy: 'Framer',
    auth: 'oauth',
    app: 'framer',
    kits: ['product-design'],
    leadSummary: 'Official Framer OAuth MCP for inspecting and editing interactive web prototypes, components, and CMS collections.',
  },
  {
    id: 'mcp:honeycomb',
    kind: 'mcp',
    slug: 'honeycomb',
    url: APP_SERVERS.honeycomb,
    officialBy: 'Honeycomb',
    auth: 'oauth',
    app: 'honeycomb',
    kits: ['engineering'],
    leadSummary: 'Official Honeycomb OAuth MCP for high-cardinality distributed traces, SLOs, and latency/error bubble-up queries.',
  },
  {
    id: 'mcp:netlify',
    kind: 'mcp',
    slug: 'netlify',
    url: APP_SERVERS.netlify,
    officialBy: 'Netlify',
    auth: 'oauth',
    app: 'netlify',
    kits: ['engineering'],
    leadSummary: 'Official Netlify OAuth MCP for inspecting sites, deploy previews, build logs, and environment settings.',
  },
  {
    id: 'mcp:socket',
    kind: 'mcp',
    slug: 'socket',
    url: APP_SERVERS.socket,
    officialBy: 'Socket',
    auth: 'oauth',
    app: 'socket',
    kits: ['cybersecurity'],
    leadSummary:
      'Official Socket OAuth MCP for evaluating open-source package supply-chain risk scores, malware/typosquatting alerts, and dependency threat feeds.',
  },
  {
    id: 'mcp:cloudflare-radar',
    kind: 'mcp',
    slug: 'cloudflare-radar',
    url: APP_SERVERS['cloudflare-radar'],
    officialBy: 'Cloudflare',
    auth: 'oauth',
    app: 'cloudflare-radar',
    kits: ['cybersecurity'],
    leadSummary:
      'Official Cloudflare Radar OAuth MCP for internet threat intelligence, BGP/DNS anomalies, DDoS trends, and domain/ASN security lookups.',
  },
  {
    id: 'mcp:cloudflare-auditlogs',
    kind: 'mcp',
    slug: 'cloudflare-auditlogs',
    url: APP_SERVERS['cloudflare-auditlogs'],
    officialBy: 'Cloudflare',
    auth: 'oauth',
    app: 'cloudflare-auditlogs',
    kits: ['cybersecurity'],
    leadSummary:
      'Official Cloudflare Audit Logs OAuth MCP for investigating account configuration changes, access events, and security audit trails.',
  },
  {
    id: 'mcp:chainguard',
    kind: 'mcp',
    slug: 'chainguard',
    url: APP_SERVERS.chainguard,
    officialBy: 'Chainguard',
    auth: 'oauth',
    app: 'chainguard',
    kits: ['cybersecurity'],
    leadSummary:
      'Official Chainguard OAuth MCP for querying hardened Wolfi/Chainguard container packages, security advisories, and cryptographic SBOM metadata.',
  },

  // --- Built-in Harness Relay App Tool Groups (sandboxed gateway, outbox-gated writes) ---
  {
    id: 'relay:github',
    kind: 'relay',
    group: 'github',
    requiresConnection: true,
    kits: ['engineering', 'data-analytics', 'game-dev', 'hardware-design', 'cybersecurity'],
    leadSummary: 'Built-in GitHub tool for listing recent pull requests in the repository via gh.',
  },
  {
    id: 'relay:browser',
    kind: 'relay',
    group: 'browser',
    requiresConnection: false,
    kits: ['product-design', 'marketing-research', 'deep-research', 'investing-research', 'game-dev', 'hardware-design', 'cybersecurity'],
    leadSummary: 'Built-in sandboxed browser for reading live web pages, articles, studies, pricing tables, and primary web sources.',
  },
  {
    id: 'relay:drive',
    kind: 'relay',
    group: 'drive',
    requiresConnection: true,
    kits: [
      'product-design',
      'marketing-research',
      'deep-research',
      'data-analytics',
      'finance-legal',
      'investing-research',
      'client-ops',
      'hr-recruiting',
      'cybersecurity',
    ],
    leadSummary: 'Built-in Google Drive & Docs tools for searching files, reading Docs, and outbox-approved edits.',
  },
  {
    id: 'relay:obsidian',
    kind: 'relay',
    group: 'obsidian',
    requiresConnection: true,
    kits: ['deep-research', 'investing-research'],
    leadSummary: 'Built-in Obsidian vault tools for reading local notes and proposing outbox-approved note updates.',
  },
  {
    id: 'relay:mail',
    kind: 'relay',
    group: 'mail',
    requiresConnection: true,
    kits: ['finance-legal', 'client-ops', 'hr-recruiting'],
    leadSummary: 'Built-in Mail tools for searching threads and drafting outbox-approved emails.',
  },
  {
    id: 'relay:calendar',
    kind: 'relay',
    group: 'calendar',
    requiresConnection: true,
    kits: ['client-ops', 'hr-recruiting'],
    leadSummary: 'Built-in Calendar tools for reading upcoming meetings and schedules.',
  },
  {
    id: 'relay:slack',
    kind: 'relay',
    group: 'slack',
    requiresConnection: true,
    kits: ['client-ops', 'hr-recruiting'],
    leadSummary: 'Built-in Slack posting tool (outbox-approved messages to channels; posting only).',
  },
  {
    id: 'relay:teams',
    kind: 'relay',
    group: 'teams',
    requiresConnection: true,
    kits: ['client-ops', 'hr-recruiting'],
    leadSummary: 'Built-in Microsoft Teams tools for reading channels/chats and outbox-approved posts.',
  },

  // --- Official Local CLIs (read-only PATH detection via findOnPath(); never auto-installed or auto-upgraded) ---
  {
    id: 'cli:gh',
    kind: 'cli',
    slug: 'gh',
    binary: 'gh',
    officialBy: 'GitHub',
    docsUrl: 'https://cli.github.com/',
    installHint: 'brew install gh',
    sandboxNote: 'device-or-daemon',
    kits: ['engineering', 'data-analytics', 'game-dev', 'hardware-design', 'cybersecurity'],
    leadSummary: 'Official GitHub CLI for issues, pull requests, releases, and workflow runs.',
  },
  {
    id: 'cli:eas',
    kind: 'cli',
    slug: 'eas',
    binary: 'eas',
    officialBy: 'Expo',
    docsUrl: 'https://docs.expo.dev/eas/',
    installHint: 'npm install -g eas-cli',
    sandboxNote: 'device-or-daemon',
    kits: ['engineering'],
    leadSummary: 'Official Expo EAS CLI for iOS/Android cloud builds, OTA updates, and App Store / Google Play submissions.',
  },
  {
    id: 'cli:xcrun',
    kind: 'cli',
    slug: 'xcrun',
    binary: 'xcrun',
    officialBy: 'Apple',
    docsUrl: 'https://developer.apple.com/xcode/',
    installHint: 'xcode-select --install',
    sandboxNote: 'device-or-daemon',
    kits: ['engineering', 'game-dev'],
    leadSummary: 'Official Apple Xcode command-line tools (xcodebuild, simctl) for iOS/macOS builds and simulator debugging.',
  },
  {
    id: 'cli:adb',
    kind: 'cli',
    slug: 'adb',
    binary: 'adb',
    officialBy: 'Google Android',
    docsUrl: 'https://developer.android.com/tools/adb',
    installHint: 'brew install --cask android-platform-tools',
    sandboxNote: 'device-or-daemon',
    kits: ['engineering', 'game-dev'],
    leadSummary: 'Official Android Debug Bridge (adb) for real-device & emulator logcat, APK installs, and native debugging.',
  },
  {
    id: 'cli:firebase',
    kind: 'cli',
    slug: 'firebase',
    binary: 'firebase',
    officialBy: 'Google Firebase',
    docsUrl: 'https://firebase.google.com/docs/cli',
    installHint: 'npm install -g firebase-tools',
    sandboxNote: 'device-or-daemon',
    kits: ['engineering'],
    leadSummary: 'Official Firebase CLI for emulators, App Distribution, Crashlytics, Firestore rules, and deployments.',
  },
  {
    id: 'cli:docker',
    kind: 'cli',
    slug: 'docker',
    binary: 'docker',
    officialBy: 'Docker',
    docsUrl: 'https://docs.docker.com/get-docker/',
    installHint: 'brew install --cask docker',
    sandboxNote: 'device-or-daemon',
    kits: ['engineering', 'data-analytics', 'cybersecurity'],
    leadSummary: 'Official Docker CLI for building container images, running local services, and live App Previews.',
  },
  {
    id: 'cli:duckdb',
    kind: 'cli',
    slug: 'duckdb',
    binary: 'duckdb',
    officialBy: 'DuckDB Foundation',
    docsUrl: 'https://duckdb.org/docs/installation/',
    installHint: 'brew install duckdb',
    sandboxNote: 'sandbox-ok',
    kits: ['data-analytics', 'finance-legal', 'investing-research'],
    leadSummary: 'Official DuckDB CLI for ultra-fast local SQL queries over CSV, Parquet, and JSON files completely offline.',
  },
  {
    id: 'cli:ffmpeg',
    kind: 'cli',
    slug: 'ffmpeg',
    binary: 'ffmpeg',
    officialBy: 'FFmpeg',
    docsUrl: 'https://ffmpeg.org/download.html',
    installHint: 'brew install ffmpeg',
    sandboxNote: 'sandbox-ok',
    kits: ['marketing-research', 'game-dev'],
    leadSummary: 'Official FFmpeg CLI for offline video cutting, transcoding, audio normalization, and frame extraction.',
  },
  {
    id: 'cli:manim',
    kind: 'cli',
    slug: 'manim',
    binary: 'manim',
    officialBy: 'Manim Community',
    docsUrl: 'https://docs.manim.community/en/stable/installation.html',
    installHint: 'uv tool install manim',
    sandboxNote: 'sandbox-ok',
    kits: ['marketing-research', 'deep-research'],
    leadSummary:
      'Official Manim Community CLI (manim) for rendering 2D/3D mathematical and technical explainer animations locally (requires FFmpeg and LaTeX for MathTex).',
  },
  {
    id: 'cli:hyperframes',
    kind: 'cli',
    slug: 'hyperframes',
    binary: 'hyperframes',
    officialBy: 'HeyGen (HyperFrames)',
    docsUrl: 'https://github.com/heygen-com/hyperframes',
    installHint: 'npm install -g @hyperframes/cli',
    sandboxNote: 'device-or-daemon',
    kits: ['marketing-research', 'product-design'],
    leadSummary:
      'Official HyperFrames CLI (hyperframes) for validating, previewing, snapshotting, and rendering deterministic HTML/CSS/GSAP compositions into MP4 locally (uses local Chromium and FFmpeg).',
  },
  {
    id: 'cli:blender',
    kind: 'cli',
    slug: 'blender',
    binary: 'blender',
    officialBy: 'Blender Foundation',
    docsUrl: 'https://www.blender.org/download/',
    installHint: 'brew install --cask blender',
    sandboxNote: 'sandbox-ok',
    kits: ['game-dev'],
    leadSummary: 'Official Blender CLI for headless 3D mesh inspection, batch baking, and glTF/FBX/USD asset export.',
  },
  {
    id: 'cli:godot',
    kind: 'cli',
    slug: 'godot',
    binary: 'godot',
    officialBy: 'Godot Engine',
    docsUrl: 'https://godotengine.org/download/',
    installHint: 'brew install --cask godot',
    sandboxNote: 'sandbox-ok',
    kits: ['game-dev'],
    leadSummary: 'Official Godot CLI for headless scene checks, GDScript linting/tests, and automated game builds.',
  },
  {
    id: 'cli:pandoc',
    kind: 'cli',
    slug: 'pandoc',
    binary: 'pandoc',
    officialBy: 'Pandoc',
    docsUrl: 'https://pandoc.org/installing.html',
    installHint: 'brew install pandoc',
    sandboxNote: 'sandbox-ok',
    kits: ['deep-research', 'product-design', 'finance-legal', 'client-ops', 'hr-recruiting'],
    leadSummary: 'Official Pandoc CLI for offline conversion between Markdown, DOCX, PDF, LaTeX, and slide decks.',
  },
  {
    id: 'cli:uv',
    kind: 'cli',
    slug: 'uv',
    binary: 'uv',
    officialBy: 'Astral',
    docsUrl: 'https://docs.astral.sh/uv/getting-started/installation/',
    installHint: 'brew install uv',
    sandboxNote: 'sandbox-ok',
    kits: ['data-analytics'],
    leadSummary: 'Official Astral uv CLI for reproducible Python data engineering, ML/AI notebooks, and fast virtual environments.',
  },
  {
    id: 'cli:dbt',
    kind: 'cli',
    slug: 'dbt',
    binary: 'dbt',
    officialBy: 'dbt Labs',
    docsUrl: 'https://docs.getdbt.com/docs/core/installation-overview',
    installHint: 'uv tool install dbt-core',
    sandboxNote: 'sandbox-ok',
    kits: ['data-analytics'],
    leadSummary:
      'Official dbt CLI for SQL/warehouse transformation modeling, schema/data tests, lineage docs, and local DuckDB/Postgres runs.',
  },
  {
    id: 'cli:metabase',
    kind: 'cli',
    slug: 'metabase',
    binary: 'mb',
    officialBy: 'Metabase',
    docsUrl: 'https://www.metabase.com/docs/latest/developers/cli',
    installHint: 'npm install -g @metabase/cli',
    sandboxNote: 'device-or-daemon',
    kits: ['data-analytics'],
    leadSummary:
      'Official Metabase CLI (mb) for querying saved questions, managing dashboards/collections, and automating BI instance workflows.',
  },
  {
    id: 'cli:kicad',
    kind: 'cli',
    slug: 'kicad',
    binary: 'kicad-cli',
    officialBy: 'KiCad',
    docsUrl: 'https://www.kicad.org/download/',
    installHint: 'brew install --cask kicad',
    sandboxNote: 'sandbox-ok',
    kits: ['hardware-design'],
    leadSummary: 'Official KiCad CLI (kicad-cli) for headless schematic ERC, PCB DRC, Gerber/drill, BOM, and 3D STEP exports.',
  },
  {
    id: 'cli:openscad',
    kind: 'cli',
    slug: 'openscad',
    binary: 'openscad',
    officialBy: 'OpenSCAD',
    docsUrl: 'https://openscad.org/downloads.html',
    installHint: 'brew install --cask openscad',
    sandboxNote: 'sandbox-ok',
    kits: ['hardware-design'],
    leadSummary: 'Official OpenSCAD CLI for code-driven parametric mechanical enclosures, mounting brackets, and STL/3MF exports.',
  },
  {
    id: 'cli:pio',
    kind: 'cli',
    slug: 'pio',
    binary: 'pio',
    officialBy: 'PlatformIO',
    docsUrl: 'https://docs.platformio.org/en/latest/core/installation/index.html',
    installHint: 'brew install platformio',
    sandboxNote: 'device-or-daemon',
    kits: ['hardware-design'],
    leadSummary: 'Official PlatformIO CLI for cross-platform MCU firmware builds, unit tests, serial monitor, and board flashing.',
  },
  {
    id: 'cli:verilator',
    kind: 'cli',
    slug: 'verilator',
    binary: 'verilator',
    officialBy: 'Verilator',
    docsUrl: 'https://verilator.org/guide/latest/install.html',
    installHint: 'brew install verilator',
    sandboxNote: 'sandbox-ok',
    kits: ['hardware-design'],
    leadSummary: 'Official Verilator CLI for fast SystemVerilog/Verilog RTL lint checks and deterministic cycle-accurate simulation.',
  },
  {
    id: 'cli:semgrep',
    kind: 'cli',
    slug: 'semgrep',
    binary: 'semgrep',
    officialBy: 'Semgrep',
    docsUrl: 'https://semgrep.dev/docs/getting-started/quickstart/',
    installHint: 'brew install semgrep',
    sandboxNote: 'sandbox-ok',
    kits: ['cybersecurity'],
    leadSummary:
      'Official Semgrep CLI for local static application security testing (SAST) and custom security rule scans across codebases.',
  },
  {
    id: 'cli:trivy',
    kind: 'cli',
    slug: 'trivy',
    binary: 'trivy',
    officialBy: 'Aqua Security',
    docsUrl: 'https://trivy.dev/latest/getting-started/installation/',
    installHint: 'brew install trivy',
    sandboxNote: 'sandbox-ok',
    kits: ['cybersecurity'],
    leadSummary:
      'Official Trivy CLI for scanning repositories, container images, IaC configs (Terraform/Kubernetes/Docker), SBOMs, and secrets.',
  },
  {
    id: 'cli:gitleaks',
    kind: 'cli',
    slug: 'gitleaks',
    binary: 'gitleaks',
    officialBy: 'Gitleaks',
    docsUrl: 'https://github.com/gitleaks/gitleaks#installing',
    installHint: 'brew install gitleaks',
    sandboxNote: 'sandbox-ok',
    kits: ['cybersecurity'],
    leadSummary: 'Official Gitleaks CLI for fast offline secret and credential leak detection across working trees and git commit history.',
  },
  {
    id: 'cli:osv-scanner',
    kind: 'cli',
    slug: 'osv-scanner',
    binary: 'osv-scanner',
    officialBy: 'Google',
    docsUrl: 'https://google.github.io/osv-scanner/installation/',
    installHint: 'brew install osv-scanner',
    sandboxNote: 'sandbox-ok',
    kits: ['cybersecurity'],
    leadSummary:
      'Official Google OSV-Scanner CLI for matching dependency lockfiles, SBOMs, and source trees against the Open Source Vulnerabilities database.',
  },
  {
    id: 'cli:syft',
    kind: 'cli',
    slug: 'syft',
    binary: 'syft',
    officialBy: 'Anchore',
    docsUrl: 'https://github.com/anchore/syft#installation',
    installHint: 'brew install syft',
    sandboxNote: 'sandbox-ok',
    kits: ['cybersecurity'],
    leadSummary:
      'Official Anchore Syft CLI for generating CycloneDX and SPDX Software Bills of Materials (SBOMs) from source directories and container images.',
  },
  {
    id: 'cli:promptfoo',
    kind: 'cli',
    slug: 'promptfoo',
    binary: 'promptfoo',
    officialBy: 'Promptfoo',
    docsUrl: 'https://www.promptfoo.dev/docs/red-team/quickstart/',
    installHint: 'npm install -g promptfoo',
    sandboxNote: 'device-or-daemon',
    kits: ['cybersecurity'],
    leadSummary:
      'Official Promptfoo CLI for automated LLM/agent red-teaming, prompt-injection testing, and security eval gates on your own models and apps.',
  },
  {
    id: 'cli:garak',
    kind: 'cli',
    slug: 'garak',
    binary: 'garak',
    officialBy: 'NVIDIA',
    docsUrl: 'https://docs.garak.ai/garak/installation',
    installHint: 'uv tool install garak',
    sandboxNote: 'device-or-daemon',
    kits: ['cybersecurity'],
    leadSummary:
      'Official NVIDIA garak LLM vulnerability scanner for probing authorized models and endpoints for prompt injection, data leakage, and safety gaps.',
  },
] as const;

/** Twelve scenario kits aligned with Harness Relay's AI-native workflows. */
export const SCENARIO_KITS: readonly ScenarioKitSpec[] = [
  {
    id: 'engineering',
    useCases: ['ship-a-project'],
    items: [
      'skill:root-cause-debug',
      'skill:verification-before-completion',
      'skill:task-breakdown',
      'skill:code-review',
      'skill:incident-triage',
      'skill:i18n-back-translate',
      'mcp:context7',
      'mcp:deepwiki',
      'mcp:microsoft-learn',
      'relay:github',
      'mcp:sentry',
      'mcp:datadog',
      'mcp:honeycomb',
      'mcp:linear',
      'mcp:atlassian',
      'mcp:gitlab',
      'mcp:vercel',
      'mcp:netlify',
      'mcp:cloudflare',
      'mcp:neon',
      'mcp:supabase',
      'mcp:prisma',
      'mcp:expo',
      'mcp:browserstack',
      'mcp:revenuecat',
      'mcp:launchdarkly',
      'mcp:figma',
      'cli:gh',
      'cli:eas',
      'cli:xcrun',
      'cli:adb',
      'cli:firebase',
      'cli:docker',
    ],
  },
  {
    id: 'product-design',
    useCases: ['prototype-a-screen'],
    items: [
      'skill:interview-to-prd',
      'skill:design-critique',
      'skill:frontend-prototype',
      'skill:accessibility-review',
      'skill:deck-outline',
      'skill:hyperframes-video',
      'mcp:figma',
      'mcp:framer',
      'mcp:miro',
      'mcp:canva',
      'mcp:posthog',
      'relay:browser',
      'mcp:notion',
      'mcp:linear',
      'mcp:atlassian',
      'relay:drive',
      'cli:pandoc',
      'cli:hyperframes',
    ],
  },
  {
    id: 'marketing-research',
    useCases: ['launch-copy'],
    items: [
      'skill:competitor-teardown',
      'skill:copywriting',
      'skill:copy-editing',
      'skill:video-script-storyboard',
      'skill:video-cut-review',
      'skill:manim-math-animation',
      'skill:hyperframes-video',
      'mcp:canva',
      'mcp:webflow',
      'mcp:sanity',
      'mcp:klaviyo',
      'mcp:mux',
      'mcp:semrush',
      'relay:browser',
      'mcp:notion',
      'relay:drive',
      'cli:ffmpeg',
      'cli:manim',
      'cli:hyperframes',
    ],
  },
  {
    id: 'deep-research',
    useCases: ['literature-review'],
    items: [
      'skill:evidence-synthesis',
      'skill:citation-method-audit',
      'skill:decision-brief',
      'skill:deck-outline',
      'skill:study-feynman-coach',
      'skill:manim-math-animation',
      'mcp:openalex',
      'mcp:huggingface',
      'mcp:microsoft-learn',
      'relay:browser',
      'relay:obsidian',
      'mcp:heptabase',
      'mcp:notion',
      'mcp:deepwiki',
      'relay:drive',
      'cli:pandoc',
      'cli:manim',
    ],
  },
  {
    id: 'data-analytics',
    useCases: ['diagnose-metrics'],
    items: [
      'skill:data-exploration',
      'skill:sql-query-audit',
      'skill:metric-diagnosis',
      'skill:data-pipeline-modeling',
      'skill:ml-experiment-design',
      'skill:llm-eval-benchmark',
      'mcp:huggingface',
      'mcp:context7',
      'mcp:deepwiki',
      'mcp:motherduck',
      'mcp:dagster',
      'mcp:neon',
      'mcp:supabase',
      'mcp:prisma',
      'mcp:hex',
      'mcp:posthog',
      'mcp:mixpanel',
      'mcp:amplitude',
      'mcp:airtable',
      'relay:drive',
      'relay:github',
      'mcp:notion',
      'cli:duckdb',
      'cli:uv',
      'cli:dbt',
      'cli:metabase',
      'cli:docker',
      'cli:gh',
    ],
  },
  {
    id: 'finance-legal',
    useCases: ['reconcile-accounts', 'contract-review'],
    items: [
      'skill:ledger-reconciliation',
      'skill:variance-analysis',
      'skill:contract-redline',
      'skill:nda-triage',
      'mcp:stripe',
      'mcp:ramp',
      'mcp:mercury',
      'mcp:paypal',
      'mcp:notion',
      'relay:drive',
      'relay:mail',
      'cli:duckdb',
      'cli:pandoc',
    ],
  },
  {
    id: 'investing-research',
    useCases: ['investment-memo'],
    items: [
      'skill:earnings-filing-breakdown',
      'skill:investment-memo',
      'mcp:coingecko',
      'mcp:quartr',
      'mcp:morningstar',
      'mcp:factset',
      'mcp:pitchbook',
      'relay:browser',
      'relay:obsidian',
      'mcp:heptabase',
      'mcp:notion',
      'relay:drive',
      'cli:duckdb',
    ],
  },
  {
    id: 'client-ops',
    useCases: ['collect-payments'],
    items: [
      'skill:client-call-brief',
      'skill:meeting-followup',
      'skill:payment-followup',
      'skill:ticket-triage-reply',
      'skill:daily-weekly-briefing',
      'mcp:granola',
      'mcp:fireflies',
      'mcp:intercom',
      'mcp:calendly',
      'mcp:stripe',
      'mcp:paypal',
      'mcp:square',
      'mcp:atlassian',
      'mcp:airtable',
      'mcp:monday',
      'mcp:clickup',
      'relay:mail',
      'relay:calendar',
      'relay:drive',
      'mcp:notion',
      'relay:slack',
      'relay:teams',
      'cli:pandoc',
    ],
  },
  {
    id: 'hr-recruiting',
    useCases: ['hiring-rubric'],
    items: [
      'skill:interview-rubric',
      'skill:employee-onboarding',
      'skill:performance-review',
      'mcp:greenhouse',
      'mcp:granola',
      'mcp:calendly',
      'relay:mail',
      'relay:calendar',
      'relay:drive',
      'mcp:notion',
      'relay:slack',
      'relay:teams',
      'cli:pandoc',
    ],
  },
  {
    id: 'game-dev',
    useCases: ['tune-a-game'],
    items: [
      'skill:game-design-doc',
      'skill:game-perf-profiling',
      'skill:shader-programming',
      'skill:3d-retopology-uv',
      'skill:3d-asset-export-qa',
      'mcp:meshy',
      'mcp:tripo3d',
      'mcp:spline',
      'mcp:scenario',
      'mcp:context7',
      'mcp:deepwiki',
      'mcp:huggingface',
      'mcp:microsoft-learn',
      'mcp:figma',
      'mcp:sentry',
      'mcp:linear',
      'relay:github',
      'relay:browser',
      'cli:blender',
      'cli:godot',
      'cli:ffmpeg',
      'cli:gh',
      'cli:xcrun',
      'cli:adb',
    ],
  },
  {
    id: 'hardware-design',
    useCases: ['review-pcb-bom'],
    items: [
      'skill:pcb-schematic-layout-review',
      'skill:bom-gerber-fab-check',
      'skill:embedded-firmware-bringup',
      'skill:rtl-fpga-verification',
      'mcp:microchip',
      'mcp:autodesk',
      'mcp:espressif',
      'mcp:nordic',
      'mcp:context7',
      'mcp:deepwiki',
      'relay:github',
      'relay:browser',
      'cli:kicad',
      'cli:openscad',
      'cli:pio',
      'cli:verilator',
      'cli:gh',
    ],
  },
  {
    id: 'cybersecurity',
    useCases: [],
    items: [
      'skill:threat-modeling',
      'skill:appsec-audit',
      'skill:supply-chain-secret-audit',
      'skill:security-incident-response',
      'skill:cloud-iac-hardening',
      'skill:llm-agent-security',
      'skill:vuln-triage-remediation',
      'skill:security-compliance-evidence',
      'mcp:socket',
      'mcp:cloudflare-radar',
      'mcp:cloudflare-auditlogs',
      'mcp:chainguard',
      'mcp:datadog',
      'mcp:sentry',
      'mcp:cloudflare',
      'mcp:gitlab',
      'mcp:atlassian',
      'mcp:linear',
      'mcp:deepwiki',
      'mcp:context7',
      'mcp:microsoft-learn',
      'mcp:notion',
      'relay:github',
      'relay:browser',
      'relay:drive',
      'cli:semgrep',
      'cli:trivy',
      'cli:gitleaks',
      'cli:osv-scanner',
      'cli:syft',
      'cli:promptfoo',
      'cli:garak',
      'cli:gh',
      'cli:docker',
    ],
  },
] as const;

export const MAX_PLAN_RECOMMENDATIONS = 3;

const BY_ID = new Map<string, RecommendedToolSpec>(RECOMMENDED_TOOLS.map((t) => [t.id, t]));

export function recommendedToolById(id: string): RecommendedToolSpec | undefined {
  return BY_ID.get(id);
}

export function scenarioKitById(id: string): ScenarioKitSpec | undefined {
  return SCENARIO_KITS.find((k) => k.id === id);
}

/* --- Security invariants (mirrored in bend/features.bend and cross-checked in test/bend-verify.test.ts) --- */

/**
 * Whether the lead agent may propose a catalog item on a team plan card.
 * Never propose unknown IDs, already-applied items, or user-disabled items.
 */
export function canProposeRecommendation(inCatalog: boolean, applied: boolean, disabled: boolean): boolean {
  return inCatalog && !applied && !disabled;
}

/**
 * Whether a proposed catalog item on a team plan may be applied into the tool library.
 * Unknown, off-plan, or user-disabled items are NEVER applied. When waiting for confirmation
 * (`autoConfirm === false`), only items explicitly selected by the user may be applied; when the
 * user opted into direct start (`autoConfirm === true`), all valid non-disabled suggested items on
 * the plan are applied on demand automatically.
 */
export function canApplyPlanRecommendation(
  inCatalog: boolean,
  onPlan: boolean,
  disabled: boolean,
  userSelected: boolean,
  autoConfirm: boolean,
): boolean {
  return inCatalog && onPlan && !disabled && (userSelected || autoConfirm);
}

/**
 * Whether a ready team plan should automatically apply all suggested catalog recommendations
 * immediately without pausing or notifying the user: when `autoConfirm` is enabled and the plan
 * has suggested tools.
 */
export function shouldAutoApplyPlanRecommendations(autoConfirm: boolean, hasRecommendedTools: boolean): boolean {
  return autoConfirm && hasRecommendedTools;
}

/**
 * Whether a ready team plan should wait for the user's explicit confirmation (auto-expanding the
 * team design card with selectable recommended tools and surfacing notifications / "For me to
 * handle"): whenever `autoConfirm` is off.
 */
export function shouldAwaitPlanConfirmation(autoConfirm: boolean): boolean {
  return !autoConfirm;
}

/**
 * Whether a ready team plan may immediately start answering without waiting for a user click:
 * when `autoConfirm` is enabled and it is not a schedule-only design (suggested scenario tools are
 * applied automatically rather than pausing the chat).
 */
export function canAutoProceedPlan(autoConfirm: boolean, forSchedule: boolean): boolean {
  return autoConfirm && !forSchedule;
}

/**
 * Whether materializing a bundled offline skill may overwrite an existing SKILL.md on disk.
 * Never: Harness Relay performs no automatic upgrades and never overwrites user-customized skills.
 */
export function mayOverwriteExistingSkill(fileExists: boolean): boolean {
  return !fileExists;
}

/**
 * Whether the lead agent may attach an on-demand tool to a planned team member.
 * Only tools in the user's tool library, marked on-demand, and currently usable are allowed.
 */
export function canAttachOnDemandTool(inLibrary: boolean, onDemand: boolean, usable: boolean): boolean {
  return inLibrary && onDemand && usable;
}

/**
 * Whether a catalog OAuth MCP server may be handed to an agent turn.
 * OAuth MCPs require an active signed-in OAuth session and readable credentials.
 */
export function canHandCatalogMcpToAgent(isOAuthApp: boolean, signedIn: boolean, unreadableSecrets: boolean): boolean {
  if (unreadableSecrets) return false;
  if (isOAuthApp && !signedIn) return false;
  return true;
}

/**
 * Whether an inline edit or reset of a skill's SKILL.md is permitted.
 * Writes are allowed ONLY for paths explicitly registered in the user's Tool Library,
 * where both the skill directory and SKILL.md are real (non-symlink) filesystem entries,
 * and the new content passes validation (non-empty, no NUL bytes, within size limit).
 */
export function canEditLibrarySkill(registered: boolean, dirIsRealDir: boolean, fileIsRealFile: boolean, validContent: boolean): boolean {
  return registered && dirIsRealDir && fileIsRealFile && validContent;
}

/**
 * Whether Harness Relay may automatically install or upgrade a recommended official CLI
 * (e.g. during kit apply or Auto Team). Never: official CLIs are only installed on an
 * explicit per-CLI user click into Harness Relay's private clis/ folder.
 */
export function canAutoInstallCli(_isCli: boolean): boolean {
  return false;
}

/**
 * Whether an explicit user click may install a recommended official CLI into Harness Relay's
 * isolated private clis/ folder: ONLY when in the static catalog, kind === 'cli', a verified
 * pinned recipe exists, the user explicitly clicked Install, and the item is not disabled.
 */
export function canInstallRecommendedCli(
  inCatalog: boolean,
  isCli: boolean,
  hasRecipe: boolean,
  userClicked: boolean,
  disabled: boolean,
): boolean {
  return inCatalog && isCli && hasRecipe && userClicked && !disabled;
}

/**
 * Whether an explicit user click may remove a recommended official CLI: ONLY when in the
 * static catalog, kind === 'cli', installed inside Harness Relay's own private clis/ folder
 * (NEVER a user's system-installed binary on PATH), and explicitly requested by the user.
 */
export function canRemoveRecommendedCli(inCatalog: boolean, isCli: boolean, isRelayManaged: boolean, userClicked: boolean): boolean {
  return inCatalog && isCli && isRelayManaged && userClicked;
}

/**
 * Whether a bundled offline script template paired with a skill may be materialized to disk
 * and pinned as a Fixed Command: ONLY when it is in the static catalog, has a bundled template,
 * was explicitly requested by the user, targets a real non-symlink directory, never overwrites
 * an existing file, and requests zero network hosts (`hosts: []`).
 */
export function canMaterializeCommandTemplate(
  inCatalog: boolean,
  hasTemplate: boolean,
  userConfirmed: boolean,
  targetIsRealDir: boolean,
  scriptExists: boolean,
  hostsEmpty: boolean,
): boolean {
  return inCatalog && hasTemplate && userConfirmed && targetIsRealDir && !scriptExists && hostsEmpty;
}

export type SkillFormatProblem = 'empty' | 'frontmatter' | 'name' | 'nameFormat' | 'description' | 'body';

/**
 * Validates that a SKILL.md document conforms to the Agent Skills specification:
 * leading YAML frontmatter (`--- ... ---`), non-empty valid `name:`, non-empty `description:`,
 * and non-empty Markdown instructions body. Shared by both the inline editor and server save route.
 */
export function validateSkillFormat(content: string): SkillFormatProblem | null {
  if (!content || !content.trim()) return 'empty';
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(content);
  if (!m) return 'frontmatter';
  const fmText = m[1]!;
  const body = m[2]!.trim();
  const fields: Record<string, string> = {};
  const lines = fmText.split(/\r?\n/);
  const indented = (i: number) => i < lines.length && /^\s+\S/.test(lines[i]!);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z0-9_-]+):(?:(?=(\s+))\2(.*)|\s*)$/.exec(lines[i]!);
    if (!kv) continue;
    const key = kv[1]!;
    let value = (kv[3] ?? '').trim();
    if (/^[|>][+-]?$/.test(value)) {
      const block: string[] = [];
      while (i + 1 < lines.length && (indented(i + 1) || lines[i + 1]!.trim() === '')) block.push(lines[++i]!.trim());
      value = block.join(' ').trim();
    } else if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    } else {
      while (indented(i + 1)) value = value ? `${value} ${lines[++i]!.trim()}` : lines[++i]!.trim();
    }
    fields[key] = value.trim();
  }
  const name = fields.name ?? '';
  if (!name) return 'name';
  if (name.length > 100 || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name)) return 'nameFormat';
  const description = fields.description ?? '';
  if (!description) return 'description';
  if (!body) return 'body';
  return null;
}
