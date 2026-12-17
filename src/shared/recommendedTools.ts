import { APP_SERVERS } from './apps';
import type { RecommendedSkillSource, RelayToolGroup, ScenarioKitId } from './types';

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
 * - Unapplied catalog items are never silently installed by autoConfirm; user-disabled items are
 *   never proposed by the lead agent or applied from a team plan.
 */

export const SCENARIO_KIT_IDS: readonly ScenarioKitId[] = [
  'engineering',
  'product-design',
  'marketing-research',
  'deep-research',
  'finance-legal',
  'ops-localization',
] as const;

export interface RecommendedSkillSpec {
  id: `skill:${string}`;
  kind: 'skill';
  slug: string;
  kits: readonly ScenarioKitId[];
  /** Verified upstream source when adapted from a permissively-licensed repo; omitted for Harness Relay first-party skills. */
  source?: RecommendedSkillSource;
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

export type RecommendedToolSpec = RecommendedSkillSpec | RecommendedMcpSpec | RecommendedRelaySpec;

export interface ScenarioKitSpec {
  id: ScenarioKitId;
  /** Related use-case slugs from scripts/demo/use-cases/cases.ts. */
  useCases: readonly string[];
  items: readonly RecommendedToolSpec['id'][];
}

/** Curated, security-audited catalog of recommended skills, official HTTPS MCPs, and built-in apps. */
export const RECOMMENDED_TOOLS: readonly RecommendedToolSpec[] = [
  // --- Bundled offline Skills (pure Markdown SKILL.md, materialized once without overwriting) ---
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
    leadSummary: 'Require fresh verification command output immediately before claiming any bug fix, test pass, or task is complete.',
  },
  {
    id: 'skill:release-breakdown',
    kind: 'skill',
    slug: 'release-breakdown',
    kits: ['engineering'],
    leadSummary:
      'Decompose multi-part releases into ordered project tasks with exact file paths, interface handoffs, verification gates, and rollback triggers.',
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
      'Structured SEV1-SEV4 incident triage, ranked root-cause hypotheses, stakeholder status updates, and blameless 5-Whys postmortems.',
  },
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
      'Synthesize user interviews with verbatim quotes into MoSCoW-prioritized PRDs with goals, non-goals, acceptance criteria, and assumption challenges.',
  },
  {
    id: 'skill:ui-prototype-a11y',
    kind: 'skill',
    slug: 'ui-prototype-a11y',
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
      'Research competitors into a source-dated positioning, pricing, and messaging matrix with observed-fact vs inference separation.',
  },
  {
    id: 'skill:launch-copywriting',
    kind: 'skill',
    slug: 'launch-copywriting',
    kits: ['marketing-research'],
    source: {
      repo: 'coreyhaines31/marketingskills',
      path: 'skills/copywriting/SKILL.md',
      commit: '913b9028f339',
      license: 'MIT',
    },
    leadSummary:
      'Draft proof-backed taglines, landing pages, and launch posts using the competitor swap test, anti-AI-slop rules, and explicit claim verification.',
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
      'Tighten and polish existing marketing copy using the Seven Sweeps framework (clarity, voice, proof, specificity, AI-tell removal).',
  },
  {
    id: 'skill:evidence-synthesis',
    kind: 'skill',
    slug: 'evidence-synthesis',
    kits: ['deep-research'],
    leadSummary:
      'Synthesize multi-source literature thematically with inline citations, primary-vs-secondary tags, evidence-strength grading, and explicit conflicts.',
  },
  {
    id: 'skill:citation-method-audit',
    kind: 'skill',
    slug: 'citation-method-audit',
    kits: ['deep-research'],
    leadSummary:
      'Read-only verification of citations, DOIs, quantitative claims, sample sizes, confounding bias, and generalizability in research syntheses.',
  },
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
    leadSummary:
      'Two-sided bank, GL-to-subledger, and intercompany reconciliation with Timing/Adjustments/Investigation taxonomy, aging, and balanced Dr/Cr entries.',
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
      'Budget-vs-actual and period-over-period flux analysis with price/volume/mix/headcount decomposition, materiality thresholds, and waterfall bridges.',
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
      'Clause-by-clause commercial contract review against a playbook with GREEN/YELLOW/RED ratings, Tier 1-3 negotiation priorities, and drop-in redlines.',
  },
  {
    id: 'skill:triage-nda',
    kind: 'skill',
    slug: 'triage-nda',
    kits: ['finance-legal'],
    source: {
      repo: 'anthropics/knowledge-work-plugins',
      path: 'legal/skills/triage-nda/SKILL.md',
      commit: 'f25a35d97b8f',
      license: 'Apache-2.0',
    },
    leadSummary:
      'Ten-point NDA pre-screening (carveouts, term, hidden non-solicit/non-compete/residuals) classified as GREEN, YELLOW, or RED.',
  },
  {
    id: 'skill:client-call-brief',
    kind: 'skill',
    slug: 'client-call-brief',
    kits: ['ops-localization'],
    source: {
      repo: 'anthropics/knowledge-work-plugins',
      path: 'sales/skills/call-prep/SKILL.md',
      commit: 'f25a35d97b8f',
      license: 'Apache-2.0',
    },
    leadSummary:
      'Pre-call executive brief with account snapshot, attendee profiles, meeting agenda, discovery questions, likely objections, and pricing guardrails.',
  },
  {
    id: 'skill:payment-followup',
    kind: 'skill',
    slug: 'payment-followup',
    kits: ['ops-localization'],
    leadSummary:
      'Verify recent payment/mail deltas, track overdue invoices by aging tier, draft outbox-approved reminders, and stop once paid or scheduled.',
  },
  {
    id: 'skill:i18n-back-translate',
    kind: 'skill',
    slug: 'i18n-back-translate',
    kits: ['ops-localization'],
    leadSummary:
      'Preserve placeholders, ICU plurals, and RTL/tone constraints during localization, then verify accuracy via blind back-translation.',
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
    kits: ['engineering'],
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
    kits: ['engineering', 'deep-research'],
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
    kits: ['deep-research'],
    leadSummary: 'Official Hugging Face read-only HTTPS MCP for searching AI papers, models, datasets, and Hub documentation.',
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
    kits: ['engineering'],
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
    kits: ['engineering', 'product-design'],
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
    kits: ['product-design', 'marketing-research', 'deep-research', 'finance-legal', 'ops-localization'],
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
    kits: ['deep-research'],
    leadSummary: 'Official Heptabase OAuth MCP for whiteboards and research cards (paid Heptabase plan; uses provider OAuth permissions).',
  },

  // --- Built-in Harness Relay App Tool Groups (sandboxed gateway, outbox-gated writes) ---
  {
    id: 'relay:github',
    kind: 'relay',
    group: 'github',
    requiresConnection: true,
    kits: ['engineering'],
    leadSummary: 'Built-in GitHub tool for listing recent pull requests in the repository via gh.',
  },
  {
    id: 'relay:browser',
    kind: 'relay',
    group: 'browser',
    requiresConnection: false,
    kits: ['product-design', 'marketing-research', 'deep-research'],
    leadSummary: 'Built-in sandboxed browser for reading live web pages, articles, studies, pricing tables, and primary web sources.',
  },
  {
    id: 'relay:drive',
    kind: 'relay',
    group: 'drive',
    requiresConnection: true,
    kits: ['product-design', 'marketing-research', 'deep-research', 'finance-legal', 'ops-localization'],
    leadSummary: 'Built-in Google Drive & Docs tools for searching files, reading Docs, and outbox-approved edits.',
  },
  {
    id: 'relay:obsidian',
    kind: 'relay',
    group: 'obsidian',
    requiresConnection: true,
    kits: ['deep-research'],
    leadSummary: 'Built-in Obsidian vault tools for reading local notes and proposing outbox-approved note updates.',
  },
  {
    id: 'relay:mail',
    kind: 'relay',
    group: 'mail',
    requiresConnection: true,
    kits: ['finance-legal', 'ops-localization'],
    leadSummary: 'Built-in Mail tools for searching threads and drafting outbox-approved emails.',
  },
  {
    id: 'relay:calendar',
    kind: 'relay',
    group: 'calendar',
    requiresConnection: true,
    kits: ['ops-localization'],
    leadSummary: 'Built-in Calendar tools for reading upcoming meetings and schedules.',
  },
  {
    id: 'relay:slack',
    kind: 'relay',
    group: 'slack',
    requiresConnection: true,
    kits: ['ops-localization'],
    leadSummary: 'Built-in Slack posting tool (outbox-approved messages to channels; posting only).',
  },
  {
    id: 'relay:teams',
    kind: 'relay',
    group: 'teams',
    requiresConnection: true,
    kits: ['ops-localization'],
    leadSummary: 'Built-in Microsoft Teams tools for reading channels/chats and outbox-approved posts.',
  },
] as const;

/** Six scenario kits aligned with Harness Relay's twelve AI-native use cases. */
export const SCENARIO_KITS: readonly ScenarioKitSpec[] = [
  {
    id: 'engineering',
    useCases: ['fix-a-bug', 'ship-a-project', 'triage-an-alert'],
    items: [
      'skill:root-cause-debug',
      'skill:verification-before-completion',
      'skill:release-breakdown',
      'skill:incident-triage',
      'mcp:context7',
      'mcp:deepwiki',
      'relay:github',
      'mcp:sentry',
      'mcp:linear',
    ],
  },
  {
    id: 'product-design',
    useCases: ['product-spec', 'prototype-a-screen'],
    items: [
      'skill:interview-to-prd',
      'skill:ui-prototype-a11y',
      'skill:accessibility-review',
      'relay:browser',
      'mcp:notion',
      'mcp:linear',
      'relay:drive',
    ],
  },
  {
    id: 'marketing-research',
    useCases: ['launch-copy'],
    items: ['skill:competitor-teardown', 'skill:launch-copywriting', 'skill:copy-editing', 'relay:browser', 'mcp:notion', 'relay:drive'],
  },
  {
    id: 'deep-research',
    useCases: ['literature-review'],
    items: [
      'skill:evidence-synthesis',
      'skill:citation-method-audit',
      'mcp:openalex',
      'mcp:huggingface',
      'relay:browser',
      'relay:obsidian',
      'mcp:heptabase',
      'mcp:notion',
      'mcp:deepwiki',
      'relay:drive',
    ],
  },
  {
    id: 'finance-legal',
    useCases: ['reconcile-accounts', 'contract-review'],
    items: [
      'skill:ledger-reconciliation',
      'skill:variance-analysis',
      'skill:contract-redline',
      'skill:triage-nda',
      'mcp:notion',
      'relay:drive',
      'relay:mail',
    ],
  },
  {
    id: 'ops-localization',
    useCases: ['call-brief', 'collect-payments', 'translate-strings'],
    items: [
      'skill:client-call-brief',
      'skill:payment-followup',
      'skill:i18n-back-translate',
      'relay:mail',
      'relay:calendar',
      'relay:drive',
      'mcp:notion',
      'relay:slack',
      'relay:teams',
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
 * autoConfirm MUST NEVER silently install unapplied catalog items; only an explicit user selection
 * of a non-disabled catalog item on the plan (and not autoConfirm) may apply it.
 */
export function canApplyPlanRecommendation(
  inCatalog: boolean,
  onPlan: boolean,
  disabled: boolean,
  userSelected: boolean,
  autoConfirm: boolean,
): boolean {
  return inCatalog && onPlan && !disabled && userSelected && !autoConfirm;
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
