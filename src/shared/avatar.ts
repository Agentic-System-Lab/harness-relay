import { PROVIDERS, isBuiltinProvider, type AvatarAnimation, type AvatarOutfit, type AvatarSpecies, type Provider } from './types';

/*
 * Deterministic, zero-token character avatar & dynamic role-costume resolver.
 *
 * Each built-in CLI member has its own original anime cel-shaded mascot species matching its brand color,
 * and custom ACP harnesses share the `'acp'` mascot. In a conversation, the member's current role name and
 * identity description select one of 8 fitted costumes (headwear, clothing, prop and pose) plus a matching
 * subtle modal animation — or `'default'` when no specific role is assigned.
 *
 * Feature-toggle invariants (default on, classic initials + non-interactive names when off, deterministic
 * resolution, valid species/outfit paths) are formally modeled and proved in `bend/avatars.bend`.
 */

export const AVATAR_SPECIES: readonly AvatarSpecies[] = [...PROVIDERS, 'acp'];

export const AVATAR_OUTFITS: readonly AvatarOutfit[] = [
  'default',
  'architect',
  'builder',
  'reviewer',
  'security',
  'designer',
  'researcher',
  'writer',
  'lead',
];

/** The non-default role outfits available for deterministic fallback when a custom role has no keyword hit. */
const ROLE_FALLBACK_OUTFITS: readonly Exclude<AvatarOutfit, 'default' | 'lead'>[] = [
  'architect',
  'builder',
  'reviewer',
  'security',
  'designer',
  'researcher',
  'writer',
];

/** Map any provider (built-in CLI, `acp:<slug>`, or unknown legacy string) to its mascot species. */
export function avatarSpeciesFor(provider: Provider | string): AvatarSpecies {
  if (isBuiltinProvider(provider)) return provider;
  return 'acp';
}

interface OutfitMatcher {
  outfit: Exclude<AvatarOutfit, 'default'>;
  /** Matched against lowercased text; English word boundaries avoid substring collisions like "dev" in "device". */
  patterns: readonly RegExp[];
}

const OUTFIT_MATCHERS: readonly OutfitMatcher[] = [
  {
    outfit: 'lead',
    patterns: [
      /\b(lead|chief|captain|coordinator|director|manager|orchestrator|pm|product\s*manager|team\s*lead)\b/,
      /首席|隊長|統籌|總監|經理|指揮|主持|專案經理|產品經理/,
    ],
  },
  {
    outfit: 'security',
    patterns: [
      /\b(security|secops|cyber|safety|devops|sre|infra|infrastructure|compliance|privacy|sandbox|auth|legal|counsel|attorney|lawyer|guard)\b/,
      /安全|資安|防護|守護|合規|法務|法律|律師|維運|基礎設施|權限|沙盒|隱私|稽核/,
    ],
  },
  {
    outfit: 'reviewer',
    patterns: [
      /\b(reviewer|review|qa|tester|testing|test|critic|skeptic|audit|auditor|verify|verifier|fact[- ]?check|checker|evaluator|inspector|devil'?s\s*advocate)\b/,
      /審查|審閱|測試|驗證|查核|質疑|把關|批評|品質|魔鬼代言人|檢核|檢查/,
    ],
  },
  {
    outfit: 'architect',
    patterns: [
      /\b(architect|architecture|planner|planning|navigator|blueprint|system\s*design|proposer|strategist|strategy|roadmap)\b/,
      /架構|規劃|領航|藍圖|拆解|系統設計|提案|策略|路線圖|方案設計/,
    ],
  },
  {
    outfit: 'designer',
    patterns: [
      /\b(designer|design|ui|ux|visual|creative|artist|art|brand|branding|illustrator|prototype|prototyping|3d|game|video|motion|animation|media)\b/,
      /設計|視覺|介面|創意|美術|原型|影音|動畫|品牌|遊戲|風格|排版/,
    ],
  },
  {
    outfit: 'researcher',
    patterns: [
      /\b(researcher|research|analyst|analysis|analyse|analyze|data|scientist|ml|ai\s*model|finance|financial|accounting|quant|invest|investor|market|benchmark|study|scholar|economist)\b/,
      /研究|分析|資料|數據|建模|財務|會計|對帳|投資|市場|調研|學者|評估|統計|科學/,
    ],
  },
  {
    outfit: 'writer',
    patterns: [
      /\b(writer|copywriter|copy|content|editor|editorial|docs|documentation|communicator|synthesizer|summary|summarize|marketing|hr|recruit|recruiter|support|operations|ops|tutor|teacher|translator|travel|itinerary)\b/,
      /文案|寫手|編輯|文件|整合|摘要|行銷|溝通|客服|營運|人資|招募|教學|老師|翻譯|週報|企劃|旅遊|行程|寫作/,
    ],
  },
  {
    outfit: 'builder',
    patterns: [
      /\b(builder|engineer|developer|dev|coder|programmer|driver|implement|implementation|backend|frontend|fullstack|full-stack|mobile|embedded|firmware|hardware|pragmatist|maker|craftsman)\b/,
      /實作|工程師|開發|寫碼|程式|建置|務實|硬體|嵌入式|前端|後端|全端|打造/,
    ],
  },
];

/** Plain default brand handles with no distinct role title of their own. */
const PLAIN_BRAND_NAMES = new Set([
  'claude',
  'codex',
  'grok',
  'antigravity',
  'copilot',
  'muse',
  'opencode',
  'goose',
  'cline',
  'openhands',
  'pi',
  'agent',
]);

/** Generic standalone prompts (exact match) that keep the base creature when paired with a plain brand name. */
const GENERIC_SOLO_ROLE_RE = /^(?:answer this question\.?|solve (?:this|the) problem\.?)$/i;

/** Built-in parallel-comparison preset prompt where members keep their plain brand mascot instead of a job uniform. */
const PARALLEL_PRESET_ROLE_RE = /^(?:獨立提出你認為最好的完整解法|independently propose the complete solution)/i;

/** Normalize snake_case, kebab-case, and camelCase handles so English `\b` word-boundary patterns match reliably. */
function normalizeForMatching(text: string): string {
  return text
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .toLowerCase();
}

function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Determine which fitted costume a member wears in a conversation from its current role name & identity.
 * Pure, deterministic, zero-token, bilingual (EN + Traditional/Simplified Chinese).
 */
export function resolveAvatarOutfit(input: { name?: string; role?: string; isLead?: boolean }): AvatarOutfit {
  if (input.isLead) return 'lead';
  const name = (input.name ?? '').trim();
  const role = (input.role ?? '').trim();
  const lowName = name.toLowerCase();
  const lowRole = role.toLowerCase();
  const plainName = !lowName || PLAIN_BRAND_NAMES.has(lowName.replace(/[_-]?\d+$/, ''));

  // Built-in parallel-comparison preset keeps plain brand mascots without forcing a job uniform.
  if (plainName && PARALLEL_PRESET_ROLE_RE.test(role)) return 'default';

  const normName = normalizeForMatching(name);
  const normRole = normalizeForMatching(role);

  let best: Exclude<AvatarOutfit, 'default'> | undefined;
  let bestScore = 0;

  for (const { outfit, patterns } of OUTFIT_MATCHERS) {
    let score = 0;
    for (const re of patterns) {
      if (normName && re.test(normName)) score += 3;
      if (normRole && re.test(normRole)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = outfit;
    }
  }

  if (best) return best;

  // No keyword match: keep `'default'` for unroled brand-named members or generic solo prompts.
  const plainRole = !lowRole || GENERIC_SOLO_ROLE_RE.test(role);
  if (plainName && plainRole) return 'default';

  // Custom role name or bespoke role instructions: deterministically assign a role costume so teammates stay varied.
  const seed = `${lowName}|${lowRole}`;
  return ROLE_FALLBACK_OUTFITS[fnv1a(seed) % ROLE_FALLBACK_OUTFITS.length]!;
}

/** Subtle CSS idle animation paired with each costume in the member profile dialog. */
export function avatarAnimationFor(outfit: AvatarOutfit): AvatarAnimation {
  switch (outfit) {
    case 'lead':
      return 'sparkle';
    case 'designer':
      return 'float';
    case 'builder':
      return 'work';
    case 'reviewer':
      return 'inspect';
    case 'security':
      return 'guard';
    default:
      return 'bob';
  }
}

/** Public URL for a member mascot WebP sprite (`<basePath>/<species>/<outfit>.webp`). */
export function avatarSrc(species: AvatarSpecies, outfit: AvatarOutfit = 'default', basePath = '/avatars'): string {
  const cleanBase = basePath.replace(/\/+$/, '');
  return `${cleanBase}/${species}/${outfit}.webp`;
}

/**
 * Whether cartoon character avatars are rendered (`SettingsView.memberAvatars`).
 * Mirrors `member_avatar_shown` in `bend/avatars.bend`.
 */
export function memberAvatarShown(enabled: boolean): boolean {
  return enabled;
}

/**
 * Whether clicking a member's avatar or role name opens the character profile modal.
 * Only active when `memberAvatars` is enabled and the member belongs to a conversation/role context.
 * Mirrors `member_profile_clickable` in `bend/avatars.bend`.
 */
export function memberProfileClickable(enabled: boolean, interactive: boolean): boolean {
  return enabled && interactive;
}

/**
 * Whether idle CSS animations run inside the character profile modal.
 * Mirrors `modal_animation_active` in `bend/avatars.bend`.
 */
export function modalAnimationActive(enabled: boolean, reducedMotion: boolean): boolean {
  return enabled && !reducedMotion;
}

/**
 * Whether a member avatar or role name on a shared page becomes a `#member-profile-*` link
 * opening the zero-JS `:target` character profile modal.
 * Mirrors `shared_member_profile_linked` in `bend/avatars.bend`.
 */
export function sharedMemberProfileLinked(enabled: boolean, hasProfile: boolean, insideLink: boolean): boolean {
  return enabled && hasProfile && !insideLink;
}

/** The structural regions of the member character profile modal (app and shared pages). */
export type ProfileRegion = 'header' | 'stage' | 'meta' | 'role-heading' | 'role-body';

/**
 * Whether a region of the member profile modal allows vertical scrolling: only the role/identity
 * body content scrolls on the y-axis while the dialog title, character stage, badges, and role
 * heading stay fixed.
 * Mirrors `profile_region_scrolls_y` in `bend/avatars.bend`.
 */
export function profileRegionScrollsY(region: ProfileRegion): boolean {
  return region === 'role-body';
}

/**
 * Deterministic HTML element id (`member-profile-<8-hex>`) for a member profile modal on a shared
 * page, derived from a canonical profile key so repeated triggers for the same member share one
 * deduplicated `:target` modal.
 */
export function memberProfileElementId(canonicalKey: string): string {
  return `member-profile-${fnv1a(canonicalKey).toString(16).padStart(8, '0')}`;
}

/**
 * Fragment target used by Close and backdrop scrim links on shared-page member profile modals.
 * Matches no element id in the document so clicking Close clears `:target` without scrolling the page.
 */
export const SHARE_PROFILE_CLOSE_ID = 'share-profile-close';
