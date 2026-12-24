import {
  catalogFor,
  isApiBackend,
  isEndpointCli,
  isOpenProvider,
  parseBackendModel,
  PROVIDERS,
  type ApiBackend,
  type ModelOption,
  type Permission,
  type Provider,
  type ProviderModels,
} from '../shared/types';

/*
 * How each model family — and, where official maker documentation gives distinct prompting guidance for
 * supported models, each model tier or variant — takes a role best, for the lead agent to follow when it
 * writes members' roles (a team it adapts or designs, a member it adds or rewrites, or a template).
 *
 * Resolution & precedence (modeled and proved in `bend/role_guides.bend` and `PROOF.bend`):
 *   1. Harness Relay's own rules (file permission, secrets, first-line summary, relay handoffs) always win.
 *   2. Specific model guide (`MODEL_GUIDES`):
 *      - `mode: 'extend'` (cohesive families: Claude, GPT, Gemini, Grok, Muse): inherits the parent family
 *        guide as baseline and overrides or narrows it wherever they differ.
 *      - `mode: 'replace'` (distinct open-weight model families with official guides: Qwen3-Coder,
 *        DeepSeek Reasoner, GLM, Kimi, Devstral, gpt-oss): standalone guide that replaces the generic
 *        `Open-weight` fallback completely so fallback assumptions ("little context") never conflict with it.
 *   3. Model family guide (`ROLE_GUIDES`): shared baseline and automatic fallback for newer or unlisted
 *      models in that family.
 *   4. No guide (`undefined`, e.g. Cursor's Auto / `default`): follows only Harness Relay's general role rule.
 *
 * The lead reads only the guides of the families and models its available coding agents can run, and only
 * where it writes roles, with each listed model marked with its exact guide (`guide: …`).
 */

export type ModelFamily = 'claude' | 'gpt' | 'gemini' | 'grok' | 'muse' | 'composer' | 'open';

export type ModelGuideId =
  | 'claude-fable'
  | 'claude-opus'
  | 'claude-sonnet'
  | 'claude-haiku'
  | 'gpt-codex'
  | 'gpt-5-core'
  | 'gpt-6'
  | 'gpt-mini-nano'
  | 'gemini-pro'
  | 'gemini-flash'
  | 'grok-reasoning'
  | 'grok-non-reasoning'
  | 'muse-wonder'
  | 'muse-spark'
  | 'muse-ember'
  | 'open-qwen-coder'
  | 'open-deepseek-reasoner'
  | 'open-glm'
  | 'open-kimi'
  | 'open-devstral'
  | 'open-gpt-oss';

export type GuideComposition = 'extend' | 'replace';

export interface RoleGuide {
  /** How the lead's list of models marks a model of the family (`guide: <label>`), and the guide's first word. */
  label: string;
  /** Whose models these are, after the label. */
  about: string;
  /** The guide; `edits`: the member may edit files (the file permission is not read-only). */
  text: (edits: boolean) => string;
}

export interface ModelRoleGuide {
  /** Parent family this specific guide refines (`extend`) or replaces (`replace`). */
  family: ModelFamily;
  /** Whether this guide layers over (`extend`) or completely replaces (`replace`) the family guide. */
  mode: GuideComposition;
  /** Short model/tier name (`<Family> > <label>` for `extend`, `<label>` for `replace`). */
  label: string;
  /** Maker/scope shown in parentheses for `replace` guides. */
  about?: string;
  /** Model-specific guidance; `edits`: the member may edit files (the file permission is not read-only). */
  text: (edits: boolean) => string;
}

/** Resolved role guide binding for a single model. */
export interface ResolvedRoleGuide {
  family: ModelFamily;
  model?: ModelGuideId;
}

/** Minimal set of family, extended model, and standalone guides needed for the lead agent's current catalog. */
export interface LeadRoleGuides {
  families: readonly ModelFamily[];
  extended: readonly ModelGuideId[];
  standalone: readonly ModelGuideId[];
}

/**
 * Each family's baseline guide, from its makers' own prompting guides and agent docs, surveyed on 2026-12-19
 * (the sources and model-level admission criteria are in the developer guide, "Changing prompts": update the
 * date there with the guides). Only what changes how a role is written for that family, and only what holds
 * inside Harness Relay, whose briefing around the role says the rest.
 */
export const ROLE_GUIDES: Record<ModelFamily, RoleGuide> = {
  claude: {
    label: 'Claude',
    about: 'Anthropic',
    text: (edits) =>
      'calm, plain wording, no CAPS, MUST or bare "never" (it over-applies them): give a rule its scope and its reason. ' +
      `Say what the larger task is and what the member's output is for. ${edits ? 'Ask for the action itself ("change", "fix"), not suggestions, with its scope' : 'State its scope'} literally, ` +
      'and give it a stop rule: once its part is done and checked, it reports, and mentions extras instead of adding them. ' +
      'No "think hard", "double-check" or "delegate" lines: it checks and delegates readily, and how hard it thinks is its "effort", not words in the role. ' +
      'A reviewer lists every finding with its severity and confidence, not only the serious ones.',
  },
  gpt: {
    label: 'GPT',
    about: "OpenAI, Codex's models too",
    text: () =>
      'less is more: a few sentences, outcome first (the goal, what done looks like, the constraints, when to stop), each instruction once, no step-by-step procedure. ' +
      'MUST and NEVER only for true invariants; words like "be thorough" make it overdo. ' +
      "Leave out what its coding agent already gives it (the project's AGENTS.md, its tools, plans and progress updates), and do not ask for an upfront plan or preambles. " +
      "Conflicting instructions make it stall: keep the role consistent with itself and with its teammates' roles. Say how much testing its part needs. " +
      'No "think step by step": how hard it thinks is its "effort".',
  },
  gemini: {
    label: 'Gemini',
    about: 'Google',
    text: () =>
      'short and direct, no persuasive language or elaborate prompting tricks (it over-analyzes them). ' +
      'A working role, not a character (it may ignore instructions to stay in character). Say what it owns, what it must not touch, and what done looks like. ' +
      "Put its hard limits (what not to do, the reply's format, numbers) last in the role. " +
      'Scope a rule like "do not guess" ("use only the files in the working directory") instead of making it blanket. It reports briefly by default: say what its reply must contain.',
  },
  grok: {
    label: 'Grok',
    about: 'xAI',
    text: () =>
      'concrete goals, with the files, folders and commands its part involves, and no context it does not need (that sends it off course). ' +
      'Cover the task, what is expected, the edge cases and what done looks like, each in one short line. ' +
      "State its constraints and the reply's format directly, and what its report must contain.",
  },
  muse: {
    label: 'Muse',
    about: 'Meta, as Muse Code runs them',
    text: (edits) =>
      `${edits ? 'a goal and an objective check (a failing test to make pass, a command that must succeed)' : 'a goal and an objective check (files, symbols or read-only checks that verify its findings)'}, not a script of steps. ` +
      'State its limits as "You do not …", and what it hands over, written so that teammates can build on it without asking back.',
  },
  composer: {
    label: 'Composer',
    about: "Cursor's own models",
    text: (edits) =>
      "short, one responsibility, the workflow and the reply's format. A goal it can verify, with the commands to run (tests, type checks, linters). " +
      `An explicit scope${edits ? ': the files it may change ("do not write code" for a role that must not edit), and' : ', and'} which shortcuts are off limits (it finds workarounds).`,
  },
  open: {
    label: 'Open-weight',
    about: 'other local or self-hosted open-weight models without a dedicated guide',
    text: (edits) =>
      'they infer less and have little context to spare. ' +
      'A short role of numbered rules that do not overlap: one scoped task (the files or functions, and when it is done), measurable criteria instead of words like "better", and the reply\'s format. ' +
      `${edits ? 'Tell it to make the changes itself with its tools, never to hand code to the user' : 'Tell it to read the files it needs with its tools instead of guessing'}. ` +
      'No mode switches (/think, /no_think, "Reasoning: high"): most of them ignore these in a role, and how hard it thinks is its "effort" and its server\'s.',
  },
};

/**
 * Model-specific prompting refinements backed by each maker's official documentation (surveyed 2026-12-19).
 * `extend` entries hold only the delta or override over their parent family guide; `replace` entries stand
 * alone for open-weight families whose official guidance contradicts the generic `open` fallback.
 */
export const MODEL_GUIDES: Record<ModelGuideId, ModelRoleGuide> = {
  'claude-fable': {
    family: 'claude',
    mode: 'extend',
    label: 'Fable',
    text: () =>
      'pushes deeper and runs longer autonomously: state measurable completion criteria, a hard scope ceiling and a brief progress-update cadence, and avoid step-by-step micromanagement or excessive negative rules.',
  },
  'claude-opus': {
    family: 'claude',
    mode: 'extend',
    label: 'Opus',
    text: () =>
      'tends to over-narrate actions and write longer replies by default: state explicit brevity or report-length limits when concise output is wanted, and never add redundant self-check instructions.',
  },
  'claude-sonnet': {
    family: 'claude',
    mode: 'extend',
    label: 'Sonnet',
    text: (edits) =>
      `high initiative out of the box: ${edits ? 'state explicit edit boundaries and' : 'state explicit scope boundaries and'} expected fallback behavior when a tool call or lookup fails.`,
  },
  'claude-haiku': {
    family: 'claude',
    mode: 'extend',
    label: 'Haiku',
    text: () =>
      'overrides verbose rationale: keep the role ultra-brief and atomic with direct action verbs and an exact output format, without long background prose.',
  },
  'gpt-codex': {
    family: 'gpt',
    mode: 'extend',
    label: 'Codex',
    text: (edits) =>
      `${edits ? 'built for long-horizon coding: anchor it on verifiable checks (a failing test to make pass or a command that must succeed) and clear autonomy limits' : 'anchor it on verifiable checks (files, symbols or read-only commands that prove its findings)'}, not procedural recipes.`,
  },
  'gpt-5-core': {
    family: 'gpt',
    mode: 'extend',
    label: 'GPT-5.2/5.4',
    text: () =>
      'conservative grounding and terse by default: give quantitative output bounds (sentence or bullet limits) instead of vague "be brief", and state explicitly whether to ask or proceed with a fallback when data is missing.',
  },
  'gpt-6': {
    family: 'gpt',
    mode: 'extend',
    label: 'GPT-6',
    text: () =>
      'defaults to scannable lists and tables (ask for concise paragraphs if prose is wanted); state concrete decision boundaries for what it may do autonomously versus what requires asking, rather than blanket "always ask" rules.',
  },
  'gpt-mini-nano': {
    family: 'gpt',
    mode: 'extend',
    label: 'Mini/Nano',
    text: () =>
      'fast executor tier: bound the role to one narrow, well-defined task (navigation, extraction, classification or focused work) with a strict output contract, not open-ended architecture.',
  },
  'gemini-pro': {
    family: 'gemini',
    mode: 'extend',
    label: 'Pro',
    text: (edits) =>
      `${edits ? 'plans aggressively and may over-refactor nearby code: state explicitly what files or abstractions must stay untouched, and' : 'state explicitly'} how to resolve conflicting sources across large contexts.`,
  },
  'gemini-flash': {
    family: 'gemini',
    mode: 'extend',
    label: 'Flash',
    text: () =>
      'speed-tuned with lighter default deliberation: anchor directly to specific files or targets and specify a tight, template-driven output structure rather than open-ended multi-hop reasoning.',
  },
  'grok-reasoning': {
    family: 'grok',
    mode: 'extend',
    label: 'Reasoning',
    text: () =>
      'plans internally: give high-level goals, edge cases and hard limits, and do not script rigid step-by-step procedures that conflict with its internal planner.',
  },
  'grok-non-reasoning': {
    family: 'grok',
    mode: 'extend',
    label: 'Non-reasoning',
    text: () =>
      'no hidden thinking phase: for multi-step work, spell out the exact step sequence and a strict output template instead of relying on open-ended planning.',
  },
  'muse-wonder': {
    family: 'muse',
    mode: 'extend',
    label: 'Wonder',
    text: (edits) =>
      `${edits ? 'frontier long-horizon coder: give end-to-end goals, architectural expectations and error-recovery criteria' : 'frontier long-horizon reasoner: give end-to-end analysis goals and architectural expectations'} without micromanaging intermediate steps.`,
  },
  'muse-spark': {
    family: 'muse',
    mode: 'extend',
    label: 'Spark',
    text: () =>
      'trained to ask clarifying questions on ambiguity: tighten scope, define "done" explicitly, and say who settles open questions (a named teammate or the user) and what it may decide without asking.',
  },
  'muse-ember': {
    family: 'muse',
    mode: 'extend',
    label: 'Ember',
    text: () =>
      'bounded executor, not a planner: overrides open-ended goals with one narrow, atomic, deterministic task and a strict output format.',
  },
  'open-qwen-coder': {
    family: 'open',
    mode: 'replace',
    label: 'Qwen3-Coder',
    about: 'Alibaba',
    text: (edits) =>
      `non-thinking execution-loop coder: do not ask for verbose step-by-step monologue. Drive work through tool loops (${edits ? 'read files, make targeted edits with its tools, run tests and diagnose stderr before retrying' : 'read files, search code and run read-only checks to verify findings'}), with explicit scope and a concise completion summary.`,
  },
  'open-deepseek-reasoner': {
    family: 'open',
    mode: 'replace',
    label: 'DeepSeek Reasoner',
    about: 'DeepSeek R1 / Reasoner',
    text: (edits) =>
      `native RL reasoning model: keep instructions direct and uncluttered, and never add "think step by step" or elaborate prompting tricks (they cause repetition or loops). State the goal, ${edits ? 'exact edit scope (using its tools directly)' : 'exact files to inspect with its tools'}, constraints and output format plainly.`,
  },
  'open-glm': {
    family: 'open',
    mode: 'replace',
    label: 'GLM',
    about: 'Z.ai GLM-4.5/4.7/5',
    text: (edits) =>
      `native interleaved thinking: ${edits ? 'ask for a brief plan before multi-file edits, name relative file paths explicitly, make changes with its tools, and diagnose stderr root causes rather than repeating a failed command' : 'name relative file paths explicitly, inspect files with its tools, and ground findings in observed code or command output'}. Put key constraints at the start and end of the role.`,
  },
  'open-kimi': {
    family: 'open',
    mode: 'replace',
    label: 'Kimi',
    about: 'Moonshot K2/K2.5/K3',
    text: (edits) =>
      `long-context coding model: separate task, constraints and expected output cleanly, name exact verification checks ${edits ? 'to run after each change (editing directly with its tools)' : '(inspecting files directly with its tools)'}, and give explicit visual or layout criteria when UI screenshots are involved.`,
  },
  'open-devstral': {
    family: 'open',
    mode: 'replace',
    label: 'Devstral',
    about: 'Mistral',
    text: (edits) =>
      `agentic coding model: frame work as ${edits ? 'explore, analyze, plan, edit with its tools and verify via tests' : 'explore, analyze and report with file references'}, with explicit coding conventions, boundaries and how to diagnose test failures.`,
  },
  'open-gpt-oss': {
    family: 'open',
    mode: 'replace',
    label: 'gpt-oss',
    about: 'OpenAI open-weight',
    text: (edits) =>
      `concise developer-style instructions (outcome, constraints, ${edits ? 'direct tool edits and verification' : 'tool-grounded inspection'} and output format), not verbose step lists. Never put "Reasoning: high" or mode switches in the role: reasoning effort is set by its effort parameter or server.`,
  },
};

/** The families in the order the lead reads them (generic `open` fallback last). */
const FAMILIES: ModelFamily[] = ['claude', 'gpt', 'gemini', 'grok', 'muse', 'composer', 'open'];
const PROPRIETARY_FAMILIES: ModelFamily[] = ['claude', 'gpt', 'gemini', 'grok', 'muse', 'composer'];
const MODEL_GUIDE_ORDER = Object.keys(MODEL_GUIDES) as ModelGuideId[];
const EXTENDED_IDS = MODEL_GUIDE_ORDER.filter((id) => MODEL_GUIDES[id].mode === 'extend');
const STANDALONE_IDS = MODEL_GUIDE_ORDER.filter((id) => MODEL_GUIDES[id].mode === 'replace');

/**
 * The guides for the roles the lead writes, as a section of its prompt: only the families and model-specific
 * notes present in `selection`, each for the file permission the team works with. Empty when none apply.
 */
export function roleGuidesForLead(selection: readonly ModelFamily[] | LeadRoleGuides, permission: Permission): string {
  const { families, extended, standalone }: LeadRoleGuides = Array.isArray(selection)
    ? { families: [...selection], extended: [], standalone: [] }
    : (selection as LeadRoleGuides);
  if (!families.length && !standalone.length) return '';
  const edits = permission !== 'read-only';
  const lines: string[] = [];
  let hasExtended = false;
  for (const f of PROPRIETARY_FAMILIES) {
    if (!families.includes(f)) continue;
    lines.push(`- ${ROLE_GUIDES[f].label} (${ROLE_GUIDES[f].about}): ${ROLE_GUIDES[f].text(edits)}`);
    for (const id of EXTENDED_IDS) {
      const mg = MODEL_GUIDES[id];
      if (mg.family === f && extended.includes(id)) {
        lines.push(`  - ${ROLE_GUIDES[f].label} > ${mg.label}: ${mg.text(edits)}`);
        hasExtended = true;
      }
    }
  }
  for (const id of STANDALONE_IDS) {
    if (!standalone.includes(id)) continue;
    const mg = MODEL_GUIDES[id];
    lines.push(`- ${mg.label}${mg.about ? ` (${mg.about})` : ''}: ${mg.text(edits)}`);
  }
  if (families.includes('open')) {
    lines.push(`- ${ROLE_GUIDES.open.label} (${ROLE_GUIDES.open.about}): ${ROLE_GUIDES.open.text(edits)}`);
  }
  const priority = hasExtended
    ? ' Priority: Harness Relay\'s rules above (permission, secrets, first-line summary, relay handoffs) always win; next, a specific model note ("Family > Model") overrides or narrows its family guide wherever they differ; otherwise follow the family guide.'
    : " Priority: Harness Relay's rules above (permission, secrets, first-line summary, relay handoffs) always win.";
  return `
How to write a role for the model its member runs on (its "model", else its coding agent's default model): follow the guide that model is marked with above ("guide: …"), from its makers' own guides and docs.${priority} A model marked with none (such as Auto, which picks a model by itself) follows none of them.
${lines.join('\n')}
`;
}

/** How the lead's list of models marks a family or a resolved model guide (`guide: …`). */
export function guideMark(target: ModelFamily | ResolvedRoleGuide): string {
  if (typeof target === 'string') return `guide: ${ROLE_GUIDES[target].label}`;
  if (target.model) {
    const mg = MODEL_GUIDES[target.model];
    return mg.mode === 'replace' ? `guide: ${mg.label}` : `guide: ${ROLE_GUIDES[target.family].label} > ${mg.label}`;
  }
  return `guide: ${ROLE_GUIDES[target.family].label}`;
}

/** What a CLI runs when nothing says which model: its own family (the others name none of their own). */
const CLI_FAMILY: Partial<Record<Provider, ModelFamily>> = {
  claude: 'claude',
  codex: 'gpt',
  grok: 'grok',
  antigravity: 'gemini',
  muse: 'muse',
};

/**
 * Resolves a model id (without its API or endpoint prefix) to its family and, when official maker
 * documentation provides distinct prompting guidance for that model tier or variant, its specific
 * `ModelGuideId`.
 *
 * Match order enforces strict priority:
 *   1. Open-weight specific (`gpt-oss` before `gpt`; `qwen3-coder`, `deepseek-r1`/`reasoner`,
 *      `glm-4.5+`/`5+`, `kimi-k2+`, `devstral`) and generic open-weight names.
 *   2. Proprietary families and their specific sub-profiles (`opusplan` stays on `claude` baseline;
 *      `gpt-*-mini`/`nano` and `*-codex` before `gpt-5.2+`; `grok` non-reasoning/fast before reasoning).
 *   3. Private endpoint fallback (`onEndpoint` -> generic `open`, preventing hosted-only `muse`/`composer`
 *      profiles from matching self-hosted open-weight models).
 *   4. Hosted-only `muse` (`wonder`, `spark`, `ember`) and `composer`.
 */
export function resolveModelId(id: string, onEndpoint = false): ResolvedRoleGuide | undefined {
  const m = id.trim().toLowerCase();
  if (!m) return undefined;

  // 1. Open-weight models (specific official guides first, then generic open-weight names).
  if (/gpt-oss/.test(m)) return { family: 'open', model: 'open-gpt-oss' };
  if (/qwen3(?:\.\d+)?[-_.]coder(?![a-z])/.test(m)) return { family: 'open', model: 'open-qwen-coder' };
  if (/deepseek[-_.]?(r1|reasoner)(?![a-z0-9])/.test(m)) return { family: 'open', model: 'open-deepseek-reasoner' };
  if (/(^|[/._-])glm[-_.]?(?:4\.[5-9]|[5-9])(?![a-z0-9])/.test(m)) return { family: 'open', model: 'open-glm' };
  if (/(^|[/._-])kimi[-_.]?k[2-9](?![a-z])/.test(m)) return { family: 'open', model: 'open-kimi' };
  if (/(^|[/._-])devstral(?![a-z])/.test(m)) return { family: 'open', model: 'open-devstral' };
  if (/qwen|deepseek|glm|kimi|llama|mistral|devstral|codestral|mixtral|minimax|gemma|nemotron|granite|phi-?\d|olmo|seed-oss|hermes/.test(m))
    return { family: 'open' };

  // 2. Proprietary families & their model-specific `extend` profiles.
  if (/claude|(^|[/._-])(opus|sonnet|haiku|fable)(plan)?(?![a-z])/.test(m)) {
    if (/(^|[/._-])opusplan(?![a-z])/.test(m)) return { family: 'claude' };
    if (/(^|[/._-])fable(?![a-z])/.test(m)) return { family: 'claude', model: 'claude-fable' };
    if (/(^|[/._-])opus(?![a-z])/.test(m)) return { family: 'claude', model: 'claude-opus' };
    if (/(^|[/._-])sonnet(?![a-z])/.test(m)) return { family: 'claude', model: 'claude-sonnet' };
    if (/(^|[/._-])haiku(?![a-z])/.test(m)) return { family: 'claude', model: 'claude-haiku' };
    return { family: 'claude' };
  }
  if (/(^|[/._-])(gpt|codex|o[1-9])(?![a-z])|chatgpt/.test(m)) {
    if (/(^|[/._-])codex(?![a-z])/.test(m)) return { family: 'gpt', model: 'gpt-codex' };
    if (/(^|[/._-])(gpt|o[1-9])[^/]*[-_.](mini|nano)(?![a-z])/.test(m)) return { family: 'gpt', model: 'gpt-mini-nano' };
    if (/(^|[/._-])gpt[-_.]?6(?![0-9a-z])/.test(m)) return { family: 'gpt', model: 'gpt-6' };
    if (/(^|[/._-])gpt[-_.]?5\.[2-9](?![0-9])/.test(m)) return { family: 'gpt', model: 'gpt-5-core' };
    return { family: 'gpt' };
  }
  if (/gemini/.test(m)) {
    if (/(^|[/._-])flash(?![a-z])/.test(m)) return { family: 'gemini', model: 'gemini-flash' };
    if (/(^|[/._-])pro(?![a-z])/.test(m)) return { family: 'gemini', model: 'gemini-pro' };
    return { family: 'gemini' };
  }
  if (/grok/.test(m)) {
    if (/non[-_.]?reasoning/.test(m)) return { family: 'grok', model: 'grok-non-reasoning' };
    if (/[-_.]reasoning(?![a-z])/.test(m)) return { family: 'grok', model: 'grok-reasoning' };
    if (/(^|[/._-])fast(?![a-z])/.test(m)) return { family: 'grok', model: 'grok-non-reasoning' };
    if (/(^|[/._-])grok[-_.]?4\.[5-9](?![0-9])/.test(m)) return { family: 'grok', model: 'grok-reasoning' };
    return { family: 'grok' };
  }

  // 3. Anything else served on the user's own endpoint is open weights (Meta's open Muse models too).
  if (onEndpoint) return { family: 'open' };

  // 4. Hosted-only families.
  if (/(^|[/._-])muse(?![a-z])/.test(m)) {
    if (/(^|[/._-])wonder(?![a-z])/.test(m)) return { family: 'muse', model: 'muse-wonder' };
    if (/(^|[/._-])spark(?![a-z])/.test(m)) return { family: 'muse', model: 'muse-spark' };
    if (/(^|[/._-])ember(?![a-z])/.test(m)) return { family: 'muse', model: 'muse-ember' };
    return { family: 'muse' };
  }
  if (/(^|[/._-])composer(?![a-z])/.test(m)) return { family: 'composer' };
  return undefined;
}

/**
 * The family of a model, by its name: `opus`, `opus[1m]`, `opusplan`, `claude-sonnet-5-5`, `gpt-5.3-codex`,
 * `gpt4o`, `gemini-3.1-pro`, `grok-4.3`, `muse-spark-1.3`, `composer-1`, `Qwen/Qwen3-30B-A3B`, a gateway's
 * `anthropic/claude-sonnet-5`. An open-weight model (gpt-oss too, although OpenAI's) is `open`, and so is
 * any model the user's own endpoint serves (`onEndpoint`) but Claude, GPT, Gemini and Grok, which only a
 * gateway there can reach: such a server runs open weights (Meta's open Muse models too, whose hosted
 * ones Muse Code runs). Undefined when the name says no family (Cursor's Auto, `default`).
 */
export function modelFamily(id: string, onEndpoint = false): ModelFamily | undefined {
  return resolveModelId(id, onEndpoint)?.family;
}

/**
 * Whether a model is one of Google's own Gemini models: its id names Gemini (`modelFamily`), and the
 * name its CLI gives it, when it has one, names no other family (a Claude, GPT or open-weight model).
 * A model whose id says no maker (an Orchestrator's, say) is not taken for Google's. Antigravity runs
 * on these only (`antigravityGoogleModel`); its ids are what a run sets, so they decide.
 */
export function googleOwnModel(id: string, name?: string): boolean {
  if (modelFamily(id) !== 'gemini') return false;
  const named = name ? modelFamily(name) : undefined;
  return named === undefined || named === 'gemini';
}

/** The family of the models an open agent reaches through each model API. */
const API_FAMILY: Record<ApiBackend, ModelFamily> = { openai: 'gpt', anthropic: 'claude', xai: 'grok' };

/**
 * Resolves a CLI's model to its family and optional specific model guide, without the API or endpoint prefix
 * (an open agent's `<backend>/<model>`, an endpoint model's `<endpoint id>/<model>`), falling back to the
 * API backend's family when its name says nothing.
 */
export function resolveRoleGuide(p: Provider, id: string, option?: Pick<ModelOption, 'endpoint'>): ResolvedRoleGuide | undefined {
  const parsed = option?.endpoint || isOpenProvider(p) || isEndpointCli(p) ? parseBackendModel(id) : undefined;
  if (!parsed) return resolveModelId(id, Boolean(option?.endpoint));
  const api = !option?.endpoint && isOpenProvider(p) && isApiBackend(parsed.backend) ? parsed.backend : undefined;
  return resolveModelId(parsed.model, !api) ?? (api ? { family: API_FAMILY[api] } : undefined);
}

/**
 * The family of a CLI's model: by its own name, without the API or endpoint it is on (an open agent's
 * `<backend>/<model>`, an endpoint model's `<endpoint id>/<model>`), as open weights when the user's own
 * endpoint serves it, and through a model API, that API's family when its name says nothing.
 */
export function familyOf(p: Provider, id: string, option?: Pick<ModelOption, 'endpoint'>): ModelFamily | undefined {
  return resolveRoleGuide(p, id, option)?.family;
}

/**
 * The family of a CLI's own models when it lists none of them (its list failed, leaving its endpoint
 * models at most): Claude Code's, Codex's, Grok's, Antigravity's and Muse Code's own family.
 */
export function unlistedFamily(p: Provider, c: Pick<ProviderModels, 'models'> | undefined): ModelFamily | undefined {
  return c?.models.some((m) => !m.endpoint) ? undefined : CLI_FAMILY[p];
}

/**
 * The exact families, extended model guides, and standalone open-weight guides the lead needs for the
 * models the available CLIs offer (as their new members' accounts run them) and their defaults, plus a CLI's
 * own family when it lists none of its own models. `available` empty = unknown: every CLI.
 */
export function guidesForLead(ctx: {
  available: Provider[];
  catalog: ProviderModels[];
  accounts?: Partial<Record<Provider, string[]>>;
  /** When true, an empty `available` list means zero CLIs are eligible (do not fall back to all PROVIDERS). */
  strictAvailable?: boolean;
  /** CLIs whose unlisted default model is unavailable and must not emit `unlistedFamily()`. */
  skipUnlisted?: readonly Provider[];
}): LeadRoleGuides {
  const families = new Set<ModelFamily>();
  const extended = new Set<ModelGuideId>();
  const standalone = new Set<ModelGuideId>();
  const providers = ctx.strictAvailable || ctx.available.length ? ctx.available : PROVIDERS;
  for (const p of providers) {
    const c = catalogFor(ctx.catalog, p, ctx.accounts?.[p]?.[0]);
    const ids = [...(c?.models.map((m) => m.id) ?? []), ...(c?.defaultModel ? [c.defaultModel] : [])];
    for (const id of ids) {
      const resolved = resolveRoleGuide(
        p,
        id,
        c?.models.find((o) => o.id === id),
      );
      if (!resolved) continue;
      if (resolved.model) {
        if (MODEL_GUIDES[resolved.model].mode === 'replace') {
          standalone.add(resolved.model);
          continue;
        }
        extended.add(resolved.model);
      }
      families.add(resolved.family);
    }
    const own = ctx.skipUnlisted?.includes(p) ? undefined : unlistedFamily(p, c);
    if (own) families.add(own);
  }
  return {
    families: FAMILIES.filter((f) => families.has(f)),
    extended: EXTENDED_IDS.filter((id) => extended.has(id)),
    standalone: STANDALONE_IDS.filter((id) => standalone.has(id)),
  };
}

/**
 * The families the lead may give members: those of every model the available CLIs offer (as their new
 * members' accounts run them) and of their defaults, and a CLI's own family when it lists none of its own
 * models. `available` empty = unknown: every CLI.
 */
export function familiesForLead(ctx: {
  available: Provider[];
  catalog: ProviderModels[];
  accounts?: Partial<Record<Provider, string[]>>;
}): ModelFamily[] {
  const { families, standalone } = guidesForLead(ctx);
  const found = new Set<ModelFamily>(families);
  for (const id of standalone) found.add(MODEL_GUIDES[id].family);
  return FAMILIES.filter((f) => found.has(f));
}
