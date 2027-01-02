// Searching Settings: every card, every row of Apps and the tool library, the lead member's and Runtime limits' folded rows,
// found by their names, their sentences and a few words people use for them (`settings.search.keywords`),
// ranked, each leading where its own link does (#/settings/<section>, #/settings/apps/<item>). Pure: the page
// gives it the shown language's words; tests give it both locales.

import {
  AGENT_LIMITS,
  OPEN_PROVIDERS,
  PROVIDERS,
  PROVIDER_LABEL,
  SERVER_LIMIT_SPECS,
  isOpenProvider,
  type BuiltinProvider,
  type CustomAcpHarnessView,
  type Provider,
  type ScenarioKitId,
} from '../shared/types';
import { RECOMMENDED_TOOLS, SCENARIO_KITS } from '../shared/recommendedTools';
import { searchTerms } from '../shared/search';
import type { Messages } from './i18n';
import { LIMIT_GROUPS, limitGroupAnchor } from './runtimeLimits';
import {
  APPS_ITEMS,
  LIBRARY_ITEMS,
  OAUTH_SETTINGS,
  RECOMMENDED_TOOLS_ANCHOR,
  categoryOf,
  itemHref,
  settingsHref,
  type AppsItem,
  type LibraryItem,
  type SettingsItem,
  type SettingsSection,
} from './route';

/** The words each entry is also found by, in the shown language (`settings.search.keywords`). */
export type SearchKeywordKey = keyof Messages['settings']['search']['keywords'];

/** One thing Settings' search finds. */
export interface SettingsEntry {
  /** Unique: its section, its row, or its section and folded row. */
  id: string;
  /** The card that holds it (a category's top for Apps' card). */
  section: SettingsSection;
  /** The row of Apps and tools it is, opened by its link. */
  item?: SettingsItem;
  /** The element id of a folded row in its card with no link of its own, opened once there. */
  anchor?: string;
  /** Optional scenario kit to select in the Recommended scenario kits dropdown when chosen from search. */
  kit?: ScenarioKitId;
  title: string;
  /** Its sentence, as the page says it. */
  description: string;
  /** Where it is: its category, then the card or group holding it. */
  where: string[];
  /** Other words for it, matched but not shown. */
  keywords: string[];
  /** Words every card of its kind shares (each member's sign-in, models…), which count less than its own. */
  shared: string[];
  /** The first card of its category: a search for the category's name finds it first. */
  first?: boolean;
}

/** The lead member's folded rows, which have no link of their own: their element ids in its card. */
export const LEAD_ROWS = {
  config: 'settings-lead-config',
  routing: 'settings-lead-routing',
  chatTitles: 'settings-lead-titles',
  longTerm: 'settings-lead-memory',
  experience: 'settings-lead-experience',
  suggestions: 'settings-lead-suggestions',
  focus: 'settings-lead-focus',
  techDepth: 'settings-lead-tech-depth',
  coaching: 'settings-lead-coaching',
} as const;

export const BACKENDS_ROWS = {
  keys: 'settings-backends-keys',
  ollama: 'settings-backends-ollama',
  endpoints: 'settings-backends-endpoints',
} as const;

export const LABS_ROWS = {
  tools: 'labs-tools',
  decision: 'labs-decision',
} as const;

export const SESSIONS_ROWS = {
  home: 'settings-sessions-home',
  view: 'settings-sessions-view',
} as const;

export const HOME_SCREEN_ROWS = {
  install: 'settings-home-install',
  notifications: 'settings-home-notify',
} as const;

export const VOICE_DIARIZATION_ANCHOR = 'settings-voice-diarization';

export const MEMBER_AVATARS_ANCHOR = 'settings-member-avatars';

/** The element id of a sign-in member card's Environment variables disclosure. */
export const envAnchor = (p: Provider): string => `settings-env-${p}`;

/** The element id of a member card's default per-turn/session limit disclosure (default account). */
export const limitAnchor = (p: Provider): string => `settings-limit-${p}`;

/** Names a member's CLI also goes by (its program, its maker), the same in every language. */
const PROVIDER_WORDS: Record<BuiltinProvider, string> = {
  claude: 'claude, Anthropic, workflows, ultracode',
  codex: 'codex, OpenAI, ChatGPT',
  grok: 'grok, xAI',
  antigravity: 'agy, Gemini, Google',
  copilot: 'copilot, GitHub',
  muse: 'muse, Meta',
  opencode: 'opencode',
  goose: 'goose, Block',
  cline: 'cline',
  openhands: 'openhands, All Hands',
  pi: 'pi',
};

/** A keywords string as the locales write it: words or phrases separated by commas (or 、). */
export function keywordList(words: string): string[] {
  return words
    .split(/[,，、]/)
    .map((w) => w.trim())
    .filter(Boolean);
}

/** Everything Settings' search can find, in page order (the order results with the same score keep). */
export function settingsEntries(t: Messages, customAcp: readonly CustomAcpHarnessView[] = []): SettingsEntry[] {
  const s = t.settings;
  const k = s.search.keywords;
  const cat = s.categories;
  const words = (key: SearchKeywordKey) => keywordList(k[key]);
  const entries: SettingsEntry[] = [];
  const card = (section: SettingsSection, title: string, description: string, key: SearchKeywordKey) =>
    entries.push({ id: section, section, title, description, where: [cat[categoryOf(section)]], keywords: words(key), shared: [] });

  // Members: the list, the lead member and its folded rows, each member's card, then the model connections.
  card('overview', s.assistants.title, s.categoryLead.members, 'overview');
  entries.push({
    id: 'overview#memberAvatars',
    section: 'overview',
    anchor: MEMBER_AVATARS_ANCHOR,
    title: s.assistants.characterAvatars,
    description: s.assistants.characterAvatarsHint,
    where: [cat.members, s.assistants.title],
    keywords: words('memberAvatars'),
    shared: [],
  });
  card('lead', s.lead, s.leadHint, 'lead');
  const leadRow = (row: keyof typeof LEAD_ROWS, title: string, description: string) =>
    entries.push({
      id: `lead#${row}`,
      section: 'lead',
      anchor: LEAD_ROWS[row],
      title,
      description,
      where: [cat.members, s.lead],
      keywords: words(row),
      shared: [],
    });
  leadRow('config', s.leadConfig.title, s.leadConfig.summary);
  leadRow('routing', t.longTerm.routingTitle, t.longTerm.routingSummary);
  leadRow('chatTitles', s.chatTitles, s.chatTitlesSummary);
  leadRow('longTerm', t.longTerm.title, t.longTerm.summary);
  leadRow('experience', t.experience.title, t.experience.summary);
  leadRow('suggestions', t.suggestions.title, t.suggestions.summary);
  leadRow('focus', t.focus.title, t.focus.summary);
  leadRow('techDepth', t.techDepth.title, t.techDepth.summary);
  leadRow('coaching', t.coaching.settings.title, t.coaching.settings.summary);
  for (const p of [...PROVIDERS.filter((p) => !isOpenProvider(p)), ...OPEN_PROVIDERS]) {
    const open = isOpenProvider(p);
    entries.push({
      id: p,
      section: p,
      title: PROVIDER_LABEL[p],
      description: open ? s.search.hints.openAgent : s.search.hints.member,
      where: [cat.members],
      keywords: keywordList(PROVIDER_WORDS[p]),
      shared: words(open ? 'openAgent' : 'member'),
    });
    if (AGENT_LIMITS[p]) {
      const cli = p as keyof typeof t.team.limit.label;
      entries.push({
        id: `${p}#limit`,
        section: p,
        anchor: limitAnchor(p),
        title: t.team.limit.label[cli],
        description: open ? s.defaultLimitHintOpen(PROVIDER_LABEL[p]) : s.defaultLimitHint(PROVIDER_LABEL[p]),
        where: [cat.members, PROVIDER_LABEL[p]],
        keywords: words('memberLimit'),
        shared: keywordList(PROVIDER_WORDS[p]),
      });
    }
    if (!open) {
      entries.push({
        id: `${p}#env`,
        section: p,
        anchor: envAnchor(p),
        title: t.agentEnv.title,
        description: t.agentEnv.cardHint,
        where: [cat.members, PROVIDER_LABEL[p]],
        keywords: words('env'),
        shared: keywordList(PROVIDER_WORDS[p]),
      });
    }
  }
  for (const h of customAcp) {
    const usesBackend = h.authMode === 'backend';
    entries.push({
      id: h.provider,
      section: h.provider,
      title: h.name,
      description: usesBackend ? s.search.hints.openAgent : s.search.hints.member,
      where: [cat.members],
      keywords: [h.bin, h.id, ...(h.probe.capabilities.agentName ? [h.probe.capabilities.agentName] : []), 'acp'],
      shared: words(usesBackend ? 'openAgent' : 'member'),
    });
  }
  card('custom-acp', s.customAcp.title, s.customAcp.hint, 'customAcp');
  card('backends', s.backends.title, s.backends.hint, 'backends');
  entries.push(
    {
      id: 'backends#keys',
      section: 'backends',
      anchor: BACKENDS_ROWS.keys,
      title: s.backends.providerKeys,
      description: s.backends.hint,
      where: [cat.members, s.backends.title],
      keywords: ['OpenAI', 'Anthropic', 'Gemini', 'Google', 'xAI', 'Grok', 'OpenRouter', 'API key'],
      shared: [],
    },
    {
      id: 'backends#ollama',
      section: 'backends',
      anchor: BACKENDS_ROWS.ollama,
      title: s.backends.ollama.title,
      description: s.backends.ollama.hint,
      where: [cat.members, s.backends.title],
      keywords: [s.backends.ollama.installButton, s.backends.ollama.removeButton, 'Ollama', 'local', '本機模型', 'warm-up', '預熱'],
      shared: [],
    },
    {
      id: 'backends#endpoints',
      section: 'backends',
      anchor: BACKENDS_ROWS.endpoints,
      title: s.backends.endpoints,
      description: s.backends.endpointsHint,
      where: [cat.members, s.backends.title],
      keywords: [s.backends.deletedEndpoints, s.backends.manualModels, s.backends.limitsTitle, 'Ollama', 'LM Studio', 'vLLM', 'OpenRouter'],
      shared: [],
    },
  );

  // Teams: saved and built-in team templates.
  card('templates', s.templates, t.newChat.templatesHint, 'templates');

  // Tools (`apps`): Recommended scenario kits (and each kit's skills/MCPs), Common apps (group by group), sign-in settings, and the tool library.
  const a = t.apps;
  entries.push({
    id: 'apps',
    section: 'apps',
    title: a.title,
    description: s.categoryLead.apps,
    where: [cat.apps],
    keywords: [...words('apps'), a.categories.schedule, a.categories.team, a.categories.notes, a.categories.dev],
    shared: [],
  });
  const recItemsById = new Map(RECOMMENDED_TOOLS.map((item) => [item.id, item]));
  const recCopyMap = t.tools.recommendations.items as Record<string, { name: string; description: string } | undefined>;
  const kitKeywords = (kit: (typeof SCENARIO_KITS)[number]): string[] => {
    const out: string[] = [t.tools.recommendations.suggestButton];
    for (const itemId of kit.items) {
      const spec = recItemsById.get(itemId);
      const copy = recCopyMap[itemId];
      if (copy?.name) out.push(copy.name);
      if (spec) {
        if ('slug' in spec) out.push(spec.slug);
        if ('officialBy' in spec && spec.officialBy) out.push(spec.officialBy);
      }
    }
    if (kit.id === 'product-design') {
      out.push('HyperFrames', 'GSAP', 'HTML video', 'Motion graphics', 'Product launch video', '產品發佈片', '動態影片');
    } else if (kit.id === 'marketing-research') {
      out.push(
        'Manim',
        'ManimCE',
        '3Blue1Brown',
        '3b1b',
        'LaTeX',
        'MathTex',
        'HyperFrames',
        'GSAP',
        'HTML video',
        'Motion graphics',
        '數學動畫',
        '解說動畫',
        '程式化影片',
      );
    } else if (kit.id === 'deep-research') {
      out.push('Manim', 'ManimCE', '3Blue1Brown', '3b1b', 'LaTeX', 'MathTex', '數學動畫', '教學動畫', '視覺化解釋');
    } else if (kit.id === 'game-dev') {
      out.push('Unity', 'Unreal', 'Godot', 'Blender', 'Roblox', 'Three.js', 'WebGL', 'GLSL', 'HLSL', 'WGSL', 'glTF', 'FBX', 'PBR', '3D');
    } else if (kit.id === 'data-analytics') {
      out.push(
        'ETL',
        'ELT',
        'dbt',
        'Metabase',
        'mb',
        'Dagster',
        'Python',
        'uv',
        'Postgres',
        'DuckDB',
        'Parquet',
        'ML',
        'Machine Learning',
        'AI',
        'LLM',
        'Eval',
        'Benchmark',
        '資料科學',
        '資料工程',
        '機器學習',
        'AI 建模',
      );
    } else if (kit.id === 'hardware-design') {
      out.push(
        'PCB',
        'KiCad',
        'EDA',
        'BOM',
        'Gerber',
        'Excellon',
        'ESP32',
        'STM32',
        'nRF',
        'RP2040',
        'MCU',
        'Firmware',
        'Embedded',
        'FPGA',
        'RTL',
        'Verilog',
        'SystemVerilog',
        'OpenSCAD',
        'CAD',
        'STL',
        'STEP',
        '電路板',
        '韌體',
        '嵌入式',
        '硬體',
      );
    } else if (kit.id === 'cybersecurity') {
      out.push(
        'AppSec',
        'Security',
        'Cybersecurity',
        'InfoSec',
        'OWASP',
        'ASVS',
        'STRIDE',
        'Threat Model',
        'SAST',
        'CVE',
        'CWE',
        'SBOM',
        'CycloneDX',
        'SPDX',
        'SOC',
        'SIEM',
        'NIST',
        'PICERL',
        'IaC',
        'Terraform',
        'Kubernetes',
        'IAM',
        'SSRF',
        'XSS',
        'IDOR',
        'Semgrep',
        'Trivy',
        'Gitleaks',
        'OSV',
        'Syft',
        'Socket',
        'Chainguard',
        'LLM Security',
        'Agent Security',
        'Prompt Injection',
        'Jailbreak',
        'Red Teaming',
        'OWASP LLM',
        'MCP Security',
        'Promptfoo',
        'garak',
        'SARIF',
        'Pentest',
        'VDP',
        'Bug Bounty',
        'CVSS',
        'GHSA',
        'SOC 2',
        'ISO 27001',
        'NIST CSF',
        'Security Questionnaire',
        '資安',
        '資訊安全',
        '應用安全',
        '威脅建模',
        '漏洞掃描',
        '弱點分類',
        '滲透測試',
        '漏洞修補',
        '供應鏈安全',
        '事件應變',
        '機密憑證',
        '安全稽核',
        '資安合規',
        '資安問卷',
        'LLM 安全',
        'AI 安全',
        '提示詞注入',
        '紅隊測試',
      );
    }
    return out;
  };
  entries.push({
    id: 'apps#recommended',
    section: 'apps',
    anchor: RECOMMENDED_TOOLS_ANCHOR,
    title: t.tools.recommendations.title,
    description: t.apps.details.recommended,
    where: [cat.apps],
    keywords: [
      ...words('recommended'),
      t.tools.recommendations.suggestButton,
      ...SCENARIO_KITS.flatMap((kit) => [t.tools.recommendations.kits[kit.id].name, ...kitKeywords(kit)]),
    ],
    shared: [],
  });
  for (const kit of SCENARIO_KITS) {
    const kitCopy = t.tools.recommendations.kits[kit.id];
    entries.push({
      id: `apps#recommended-kit:${kit.id}`,
      section: 'apps',
      anchor: RECOMMENDED_TOOLS_ANCHOR,
      kit: kit.id,
      title: kitCopy.name,
      description: kitCopy.summary,
      where: [cat.apps, t.tools.recommendations.title],
      keywords: kitKeywords(kit),
      shared: [],
    });
  }
  const groups: Record<AppsItem, string> = {
    mail: a.categories.schedule,
    calendar: a.categories.schedule,
    teams: a.categories.team,
    slack: a.categories.team,
    drive: a.categories.notes,
    notion: a.categories.notes,
    heptabase: a.categories.notes,
    obsidian: a.categories.notes,
    github: a.categories.dev,
    browser: a.categories.dev,
    computer: a.categories.dev,
  };
  const appNames: Record<AppsItem, string> = {
    mail: t.tools.relay.groups.mail,
    calendar: t.tools.relay.groups.calendar,
    teams: 'Microsoft Teams',
    slack: 'Slack',
    drive: 'Google Drive',
    notion: 'Notion',
    heptabase: 'Heptabase',
    obsidian: 'Obsidian',
    github: 'GitHub',
    browser: t.tools.relay.groups.browser,
    computer: a.computerRow.name,
  };
  for (const item of APPS_ITEMS) {
    entries.push({
      id: item,
      section: 'apps',
      item,
      title: appNames[item],
      description: a.details[item],
      where: [cat.apps, groups[item]],
      keywords: words(item),
      shared: [],
    });
  }
  entries.push({
    id: 'apps#oauth',
    section: 'apps',
    anchor: OAUTH_SETTINGS,
    title: t.connectors.oauth.settingsTitle,
    description: t.connectors.oauth.settingsHint,
    where: [cat.apps, t.apps.title],
    keywords: words('oauth'),
    shared: [],
  });
  card('tools', t.tools.title, t.tools.hint, 'tools');
  const library: Record<LibraryItem, string> = {
    mcp: t.tools.mcp,
    skills: t.tools.skills,
    memory: t.tools.memory,
    jobs: t.tools.jobs.title,
    ui: t.tools.generativeUi.title,
    cost: t.tools.costOptimization.title,
    guard: t.workspaceOps.guard.title,
    hooks: t.checks.hooks,
    checks: t.tools.checksDefault,
  };
  for (const item of LIBRARY_ITEMS) {
    entries.push({
      id: item,
      section: 'tools',
      item,
      title: library[item],
      description: t.tools.categories[item],
      where: [cat.apps, t.tools.title],
      keywords: words(item),
      shared: [],
    });
  }

  // Notifications, then Appearance (Guided tour lives in Settings' header).
  card('notifications', t.notifications.title, t.notifications.hint, 'notifications');
  card('home-screen', t.homeScreen.title, s.search.hints.homeScreen, 'homeScreen');
  entries.push(
    {
      id: 'home-screen#install',
      section: 'home-screen',
      anchor: HOME_SCREEN_ROWS.install,
      title: t.homeScreen.installHeading,
      description: s.search.hints.homeScreen,
      where: [cat.notifications, t.homeScreen.title],
      keywords: ['iPhone', 'Safari', 'Android', 'Chrome', 'PWA', 'Home Screen', '主畫面'],
      shared: [],
    },
    {
      id: 'home-screen#notifications',
      section: 'home-screen',
      anchor: HOME_SCREEN_ROWS.notifications,
      title: t.homeScreen.notifications,
      description: t.homeScreen.ios.notify,
      where: [cat.notifications, t.homeScreen.title],
      keywords: ['push', 'mobile', 'iOS', 'Android', '鎖屏通知', '推播'],
      shared: [],
    },
  );
  card('language', s.language, s.languageHint, 'language');
  card('theme', s.appearance, s.appearanceHint, 'theme');
  entries.push({
    id: 'theme#seasonal',
    section: 'theme',
    anchor: 'settings-theme-seasonal',
    title: s.seasonal.title,
    description: s.seasonal.hint,
    where: [cat.appearance, s.appearance],
    keywords: [
      '節慶',
      '節慶主題',
      '節日',
      '聖誕',
      '春節',
      '中秋',
      '端午',
      '元宵',
      '跨年',
      '萬聖節',
      '情人節',
      'seasonal',
      'holiday',
      'festive',
      'christmas',
      'halloween',
      'thanksgiving',
      'lunar',
      'new year',
    ],
    shared: [],
  });
  entries.push({
    id: 'tour',
    section: 'tour',
    title: s.tour,
    description: s.tourHint,
    where: [s.title],
    keywords: words('tour'),
    shared: [],
  });

  // Advanced, in page order.
  card('version', s.version.title, s.version.hint, 'version');
  card('cwd', s.cwd, s.cwdHint, 'cwd');
  entries.push(
    {
      id: 'voice',
      section: 'voice',
      title: t.voice.title,
      description: t.voice.hint,
      where: [cat.advanced],
      keywords: [
        ...words('voice'),
        t.voice.modes.local,
        t.voice.modes.cloud,
        t.voice.models,
        t.voice.language,
        t.voice.bin,
        'whisper-server',
        'Groq',
        'Gemini',
      ],
      shared: [],
    },
    {
      id: 'voice#diarization',
      section: 'voice',
      anchor: VOICE_DIARIZATION_ANCHOR,
      title: t.voice.diarization.label,
      description: t.voice.diarization.hint,
      where: [cat.advanced, t.voice.title],
      keywords: ['sherpa-onnx', 'diarization', 'speaker', 'speakers', 'meeting notes', '語者分離', '講者', '會議筆記'],
      shared: [],
    },
    {
      id: 'tts',
      section: 'tts',
      title: t.tts.title,
      description: t.tts.hint,
      where: [cat.advanced],
      keywords: [
        ...words('tts'),
        t.tts.modes.browser,
        t.tts.modes.cloud,
        t.tts.modes.local,
        t.tts.briefing,
        'sherpa-onnx',
        'Kokoro',
        'OpenAI',
      ],
      shared: [],
    },
  );
  card('sandboxes', t.sandboxSetup.title, t.sandboxSetup.hint, 'sandboxes');
  card('limits', t.runtimeLimits.title, t.runtimeLimits.hint, 'limits');
  // Its groups, folded rows found by the names and environment variables of the limits in them.
  for (const group of LIMIT_GROUPS) {
    entries.push({
      id: `limits#${group.id}`,
      section: 'limits',
      anchor: limitGroupAnchor(group.id),
      title: t.runtimeLimits.groups[group.id],
      description: t.runtimeLimits.groupHints[group.id],
      where: [cat.advanced, t.runtimeLimits.title],
      keywords: group.keys.flatMap((key) => [t.runtimeLimits.items[key].label, SERVER_LIMIT_SPECS[key].env]),
      shared: [],
    });
  }
  entries.push({
    id: 'handoffs',
    section: 'handoffs',
    title: s.handoffsTitle,
    description: t.handoffs.settings.intro,
    where: [cat.advanced],
    keywords: [...words('handoffs'), t.handoffs.settings.secrets, t.handoffs.settings.commands],
    shared: [],
  });
  card('channels', t.workspaceOps.channels.title, t.workspaceOps.channels.hint, 'channels');
  card('sessions', s.sessions, s.sessionsHint, 'sessions');
  entries.push(
    {
      id: 'sessions#home',
      section: 'sessions',
      anchor: SESSIONS_ROWS.home,
      title: s.agentHome,
      description: s.agentHomeHint,
      where: [cat.advanced, s.sessions],
      keywords: ['agent home', 'work history', 'sessions', s.sessions],
      shared: [],
    },
    {
      id: 'sessions#view',
      section: 'sessions',
      anchor: SESSIONS_ROWS.view,
      title: s.agentsView,
      description: s.agentsViewHint,
      where: [cat.advanced, s.sessions],
      keywords: [s.agentsViewLink, 'agentsview', 'Tailscale', s.sessions],
      shared: [],
    },
  );
  card('remote-preview', t.remotePreview.title, t.remotePreview.hint, 'remotePreview');
  entries.push({
    id: 'publish',
    section: 'publish',
    title: t.publish.card.title,
    description: t.publish.card.hint,
    where: [cat.advanced],
    keywords: [...words('publish'), t.publish.card.apps],
    shared: [],
  });
  card('shares', t.share.list.title, t.share.list.hint, 'shares');
  card('browsers', t.browsers.title, t.browsers.hint, 'browsers');
  card('labs', t.labs.title, t.labs.hint, 'labs');
  entries.push(
    {
      id: 'labs#tools',
      section: 'labs',
      anchor: LABS_ROWS.tools,
      title: t.labs.tools.title,
      description: t.labs.tools.summary,
      where: [cat.advanced, t.labs.title],
      keywords: [t.labs.modes.code.title, t.labs.modes.rlm.title, 'RLM', 'run_code'],
      shared: [],
    },
    {
      id: 'labs#decision',
      section: 'labs',
      anchor: LABS_ROWS.decision,
      title: t.labs.decision.title,
      description: t.labs.decision.summary,
      where: [cat.advanced, t.labs.title],
      keywords: [
        t.labs.decision.backends.systemone.title,
        t.labs.decision.presetLabel,
        'ollaya',
        'Laya',
        'Winnow',
        'Von',
        'SystemOne',
        'routing',
        'triage',
      ],
      shared: [],
    },
  );

  // Plan & license (placed after Advanced).
  card('plan', s.plan.title, s.plan.subtitle, 'plan');

  const seen = new Set<string>();
  for (const entry of entries) {
    // Only category entries get `first` (header actions like Guided tour live outside categories).
    if (entry.section === 'tour') continue;
    if (!seen.has(entry.where[0]!)) entry.first = true;
    seen.add(entry.where[0]!);
  }
  return entries;
}

/** The link an entry leads to: its row's, else its card's (a folded row is opened once there). */
export const entryHref = (entry: SettingsEntry): string => (entry.item ? itemHref(entry.item) : settingsHref(entry.section));

/** Text as compared: compatibility forms folded (full-width letters, ligatures), case ignored. */
const fold = (text: string) => text.normalize('NFKC').toLowerCase();

/** Whether `term` starts a word of `text` (its start, or after a space or a punctuation mark). */
function startsWord(text: string, term: string): boolean {
  for (let at = text.indexOf(term); at >= 0; at = text.indexOf(term, at + 1)) {
    if (at === 0 || /[\s\p{P}\p{S}]/u.test(text[at - 1]!)) return true;
  }
  return false;
}

/** How well a word of the search matches one of a list of words: the whole word, the start of one, or within. */
function wordScore(words: string[], term: string, [whole, start, within]: [number, number, number]): number {
  let best = 0;
  for (const word of words) {
    if (word === term) return whole;
    if (startsWord(word, term)) best = Math.max(best, start);
    else if (word.includes(term)) best = Math.max(best, within);
  }
  return best;
}

/**
 * How well one word of the search matches an entry: 0 where it does not. Its name counts most, then its own
 * other words, the words its kind shares, where it is, and last its sentence.
 */
function termScore(entry: Folded, term: string): number {
  const { title } = entry;
  if (title === term) return 100;
  // A category's name: its first card (Members → Available members), before the cards named after it.
  if (entry.first && entry.where[0] === term) return 90;
  if (title.startsWith(term)) return 80;
  if (startsWord(title, term)) return 60;
  if (title.includes(term)) return 50;
  return (
    wordScore(entry.keywords, term, [45, 40, 30]) ||
    wordScore(entry.shared, term, [28, 26, 24]) ||
    (entry.where.some((w) => w.includes(term)) ? 20 : 0) ||
    (entry.description.includes(term) ? 10 : 0)
  );
}

interface Folded {
  first: boolean;
  title: string;
  description: string;
  where: string[];
  keywords: string[];
  shared: string[];
}

/** The search's words as compared (searchTerms' words, folded), those with a letter or a digit: empty for a search of spaces or marks. */
export const settingsTerms = (query: string): string[] => searchTerms(fold(query.trim())).filter((term) => /[\p{L}\p{N}]/u.test(term));

/** A word's singular, for one in the plural that matched nothing (models → model, switches → switch). */
function singular(term: string): string | undefined {
  if (!/^[a-z][a-z-]*[a-z]s$/.test(term) || term.endsWith('ss') || term.length < 4) return undefined;
  return /(ch|sh|x|ss)es$/.test(term) ? term.slice(0, -2) : term.slice(0, -1);
}

/** A plural word that matched nothing as typed, matched as its singular: a little less than the word itself. */
function singularScore(entry: Folded, term: string): number {
  const one = singular(term);
  return one ? termScore(entry, one) * 0.9 : 0;
}

/**
 * The entries every word of the search matches (in its name, its other words, where it is or its sentence),
 * best first: a match in its name before one in its own other words, those before the words its kind shares,
 * where it is and its sentence; the same score in page order. None for an empty search.
 */
export function searchSettings(entries: readonly SettingsEntry[], query: string): SettingsEntry[] {
  const terms = settingsTerms(query);
  if (!terms.length) return [];
  const hits: { entry: SettingsEntry; score: number; at: number }[] = [];
  entries.forEach((entry, at) => {
    const folded: Folded = {
      first: Boolean(entry.first),
      title: fold(entry.title),
      description: fold(entry.description),
      where: entry.where.map(fold),
      keywords: entry.keywords.map(fold),
      shared: entry.shared.map(fold),
    };
    let score = 0;
    for (const term of terms) {
      const one = termScore(folded, term) || singularScore(folded, term);
      if (!one) return;
      score += one;
    }
    hits.push({ entry, score, at });
  });
  return hits
    .sort((x, y) => y.score - x.score || Number(Boolean(x.entry.anchor)) - Number(Boolean(y.entry.anchor)) || x.at - y.at)
    .map((hit) => hit.entry);
}

/** What the page has now, for the entries it shows only once it does. */
export interface SettingsShown {
  /** The settings came from the server (the lead member's card, the work history, the default hooks and checks). */
  settings: boolean;
  /** A member's CLI has environment variables to pass on (their card shows only then). */
  env: boolean;
  /** Whether commercial licensing enforcement is enabled (`RELAY_LICENSE_ENFORCE=on`); Plan & license hides otherwise. */
  licenseEnforced?: boolean;
}

/** Whether the page shows what an entry leads to now: the search lists only those. */
export function entryShown(entry: SettingsEntry, shown: SettingsShown): boolean {
  if (entry.section === 'plan') return Boolean(shown.licenseEnforced);
  if (entry.id.endsWith('#env')) return shown.settings && shown.env;
  if (entry.section === 'lead' || entry.section === 'sessions' || entry.item === 'hooks' || entry.item === 'checks') return shown.settings;
  return true;
}
