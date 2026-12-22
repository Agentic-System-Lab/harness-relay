import { describe, expect, it } from 'vitest';
import { PROVIDERS, type ProviderModels } from '../src/shared/types';
import {
  familiesForLead,
  familyOf,
  guideMark,
  guidesForLead,
  MODEL_GUIDES,
  modelFamily,
  resolveModelId,
  resolveRoleGuide,
  ROLE_GUIDES,
  roleGuidesForLead,
  unlistedFamily,
  type ModelFamily,
  type ModelGuideId,
} from '../src/server/roleGuides';

describe('the family of a model', () => {
  it('is read from the ids each CLI lists', () => {
    for (const id of [
      'opus',
      'fable',
      'haiku',
      'opus[1m]',
      'sonnet[1m]',
      'opusplan',
      'claude-sonnet-5-5',
      'claude-haiku-4.5',
      'anthropic/claude-haiku-5-5',
      'sonnet-4.5-thinking',
    ])
      expect(modelFamily(id), id).toBe('claude');
    for (const id of [
      'gpt-5.3-codex',
      'gpt-6-sol',
      'gpt-5.4-nano',
      'gpt5',
      'gpt4o',
      'o3-pro',
      'openai/gpt-5.4-nano',
      'codex-mini-latest',
      'chatgpt-4o-latest',
    ])
      expect(modelFamily(id), id).toBe('gpt');
    for (const id of ['gemini-3.1-pro', 'gemini-4-argon', 'gemini-3.8-flash']) expect(modelFamily(id), id).toBe('gemini');
    for (const id of ['grok-4.3', 'grok-code-fast-1', 'xai/grok-4.20-0309-non-reasoning']) expect(modelFamily(id), id).toBe('grok');
    for (const id of ['muse-spark-1.3', 'muse-spark-1.3-contributor', 'muse-wonder-1.0']) expect(modelFamily(id), id).toBe('muse');
    expect(modelFamily('composer-1')).toBe('composer');
  });

  it('is open for open weights, also on a gateway, and for anything else an endpoint serves', () => {
    for (const id of [
      'homelab/Qwen/Qwen3-30B-A3B',
      'qwen3-coder',
      'deepseek-v3.2',
      'glm-5',
      'kimi-k3',
      'router/openai/gpt-oss-120b',
      'llama3.3:70b',
      'devstral-small',
    ])
      expect(modelFamily(id), id).toBe('open');
    expect(modelFamily('router/anthropic/claude-sonnet-5', true)).toBe('claude');
    expect(modelFamily('homelab/my-finetune', true)).toBe('open');
    // Meta's and Cursor's names on the user's own server are open weights too.
    expect(modelFamily('homelab/muse-glimmer-30b-nvfp4', true)).toBe('open');
    expect(modelFamily('my-finetune')).toBeUndefined();
  });

  it('is none for a choice that names no model', () => {
    for (const id of ['default', 'auto', '', 'cursor-fake', 'opusx', 'museum']) expect(modelFamily(id), id).toBeUndefined();
  });

  it("of a CLI's model is read without the API or endpoint it is on", () => {
    // An endpoint's id does not count: a gateway there may serve Claude.
    expect(familyOf('claude', 'qwen-box/claude-sonnet-5', { endpoint: 'qwen-box' })).toBe('claude');
    expect(familyOf('codex', 'homelab/my-finetune', { endpoint: 'homelab' })).toBe('open');
    // An open agent's `<backend>/<model>`: open weights on an endpoint, the API's family when the name says nothing.
    expect(familyOf('goose', 'homelab/muse-glimmer-30b-nvfp4')).toBe('open');
    expect(familyOf('goose', 'xai/unnamed-1')).toBe('grok');
    expect(familyOf('pi', 'anthropic/some-model')).toBe('claude');
    expect(familyOf('opencode', 'openai/gpt-5.4')).toBe('gpt');
    // Other CLIs' ids are names.
    expect(familyOf('copilot', 'default')).toBeUndefined();
    expect(familyOf('copilot', 'claude-sonnet-5.5')).toBe('claude');
  });
});

describe('model-level role guide resolution and priority', () => {
  it('resolves every supported model tier and variant with strict precedence over collisions', () => {
    const cases: [string, boolean, { family: ModelFamily; model?: ModelGuideId } | undefined][] = [
      // Claude: specific tiers vs hybrid opusplan vs family fallback
      ['fable', false, { family: 'claude', model: 'claude-fable' }],
      ['claude-fable-5-2', false, { family: 'claude', model: 'claude-fable' }],
      ['opus', false, { family: 'claude', model: 'claude-opus' }],
      ['opus[1m]', false, { family: 'claude', model: 'claude-opus' }],
      ['sonnet[1m]', false, { family: 'claude', model: 'claude-sonnet' }],
      ['claude-sonnet-5-5', false, { family: 'claude', model: 'claude-sonnet' }],
      ['haiku', false, { family: 'claude', model: 'claude-haiku' }],
      ['claude-haiku-4.5', false, { family: 'claude', model: 'claude-haiku' }],
      ['opusplan', false, { family: 'claude' }],
      ['claude-next', false, { family: 'claude' }],
      // GPT & Codex: codex and mini/nano beat generic gpt-5.x; gpt-oss beats gpt
      ['gpt-5.3-codex', false, { family: 'gpt', model: 'gpt-codex' }],
      ['codex-mini-latest', false, { family: 'gpt', model: 'gpt-codex' }],
      ['gpt-5.4-mini', false, { family: 'gpt', model: 'gpt-mini-nano' }],
      ['gpt-5.4-nano', false, { family: 'gpt', model: 'gpt-mini-nano' }],
      ['o4-mini', false, { family: 'gpt', model: 'gpt-mini-nano' }],
      ['gpt-5.4', false, { family: 'gpt', model: 'gpt-5-core' }],
      ['gpt-5.2', false, { family: 'gpt', model: 'gpt-5-core' }],
      ['gpt-6-sol', false, { family: 'gpt', model: 'gpt-6' }],
      ['gpt-6.2', false, { family: 'gpt', model: 'gpt-6' }],
      ['gpt-5', false, { family: 'gpt' }],
      ['gpt4o', false, { family: 'gpt' }],
      ['o3-pro', false, { family: 'gpt' }],
      // Gemini: Pro & Flash; Gemini 4 stays on family fallback
      ['gemini-3.1-pro', false, { family: 'gemini', model: 'gemini-pro' }],
      ['gemini-3.8-flash', false, { family: 'gemini', model: 'gemini-flash' }],
      ['gemini-4-argon', false, { family: 'gemini' }],
      // Grok: non-reasoning beats explicit reasoning, explicit reasoning beats fast, fast beats 4.5+
      ['xai/grok-4.20-0309-non-reasoning', false, { family: 'grok', model: 'grok-non-reasoning' }],
      ['grok-4-fast-non-reasoning', false, { family: 'grok', model: 'grok-non-reasoning' }],
      ['grok-4-fast-reasoning', false, { family: 'grok', model: 'grok-reasoning' }],
      ['grok-4-1-fast-reasoning', false, { family: 'grok', model: 'grok-reasoning' }],
      ['grok-code-fast-1', false, { family: 'grok', model: 'grok-non-reasoning' }],
      ['grok-4.5-fast', false, { family: 'grok', model: 'grok-non-reasoning' }],
      ['grok-4.7', false, { family: 'grok', model: 'grok-reasoning' }],
      ['grok-4.5', false, { family: 'grok', model: 'grok-reasoning' }],
      ['grok-4-reasoning', false, { family: 'grok', model: 'grok-reasoning' }],
      ['grok-4.3', false, { family: 'grok' }],
      // Muse: hosted tiers vs private-endpoint isolation
      ['muse-wonder-1.0', false, { family: 'muse', model: 'muse-wonder' }],
      ['muse-spark-1.3', false, { family: 'muse', model: 'muse-spark' }],
      ['muse-spark-1.3-contributor', false, { family: 'muse', model: 'muse-spark' }],
      ['muse-ember-1.0', false, { family: 'muse', model: 'muse-ember' }],
      ['muse-future', false, { family: 'muse' }],
      ['homelab/muse-spark-30b', true, { family: 'open' }],
      ['homelab/composer-1', true, { family: 'open' }],
      // Composer stays at family level
      ['composer-1', false, { family: 'composer' }],
      ['composer-2', false, { family: 'composer' }],
      // Open-weight standalone replace profiles vs generic open fallback
      ['qwen3-coder', false, { family: 'open', model: 'open-qwen-coder' }],
      ['qwen3_coder', false, { family: 'open', model: 'open-qwen-coder' }],
      ['Qwen/Qwen3-Coder-30B-A3B', true, { family: 'open', model: 'open-qwen-coder' }],
      ['Qwen/Qwen3-30B-A3B', true, { family: 'open' }],
      ['deepseek-r1', true, { family: 'open', model: 'open-deepseek-reasoner' }],
      ['deepseek-reasoner', false, { family: 'open', model: 'open-deepseek-reasoner' }],
      ['deepseek-v3.2', true, { family: 'open' }],
      ['glm-4.5', true, { family: 'open', model: 'open-glm' }],
      ['glm-5', true, { family: 'open', model: 'open-glm' }],
      ['glm-4', true, { family: 'open' }],
      ['kimi-k2.5', true, { family: 'open', model: 'open-kimi' }],
      ['kimi-k3', true, { family: 'open', model: 'open-kimi' }],
      ['devstral-small', true, { family: 'open', model: 'open-devstral' }],
      ['devstralv2', false, { family: 'open' }],
      ['router/openai/gpt-oss-120b', true, { family: 'open', model: 'open-gpt-oss' }],
      ['llama3.3:70b', true, { family: 'open' }],
      ['homelab/my-finetune', true, { family: 'open' }],
      // Gateway proprietary model on user's endpoint keeps its proprietary model guide
      ['router/anthropic/claude-opus-5-5', true, { family: 'claude', model: 'claude-opus' }],
      // Unknown / Auto
      ['auto', false, undefined],
      ['default', false, undefined],
    ];
    for (const [id, onEndpoint, expected] of cases) {
      expect(resolveModelId(id, onEndpoint), `${id} (endpoint=${onEndpoint})`).toEqual(expected);
    }
  });

  it('strips API and endpoint prefixes and falls back to API family only when the model name says nothing', () => {
    expect(resolveRoleGuide('claude', 'qwen-box/claude-sonnet-5', { endpoint: 'qwen-box' })).toEqual({
      family: 'claude',
      model: 'claude-sonnet',
    });
    expect(resolveRoleGuide('codex', 'homelab/qwen3-coder', { endpoint: 'homelab' })).toEqual({
      family: 'open',
      model: 'open-qwen-coder',
    });
    // Unlisted endpoint defaultModel on endpoint CLIs (without ModelOption) still strips prefix and isolates hosted families.
    expect(resolveRoleGuide('codex', 'homelab/muse-spark-30b')).toEqual({ family: 'open' });
    expect(resolveRoleGuide('codex', 'qwen-box/claude-sonnet-5')).toEqual({ family: 'claude', model: 'claude-sonnet' });
    expect(resolveRoleGuide('codex', 'homelab/my-finetune')).toEqual({ family: 'open' });
    expect(resolveRoleGuide('claude', 'homelab/composer-2')).toEqual({ family: 'open' });
    expect(resolveRoleGuide('goose', 'homelab/muse-spark-30b')).toEqual({ family: 'open' });
    expect(resolveRoleGuide('goose', 'xai/unnamed-1')).toEqual({ family: 'grok' });
    expect(resolveRoleGuide('opencode', 'openai/gpt-5.4')).toEqual({ family: 'gpt', model: 'gpt-5-core' });
    expect(resolveRoleGuide('copilot', 'default')).toBeUndefined();
  });

  it('formats guide marks distinctly for family, extended model, and standalone replace guides', () => {
    expect(guideMark('claude')).toBe('guide: Claude');
    expect(guideMark({ family: 'claude' })).toBe('guide: Claude');
    expect(guideMark({ family: 'claude', model: 'claude-haiku' })).toBe('guide: Claude > Haiku');
    expect(guideMark({ family: 'gpt', model: 'gpt-codex' })).toBe('guide: GPT > Codex');
    expect(guideMark({ family: 'open', model: 'open-qwen-coder' })).toBe('guide: Qwen3-Coder');
    expect(guideMark({ family: 'open' })).toBe('guide: Open-weight');
  });
});

describe('the families and guides the lead reads', () => {
  const claude: ProviderModels = { provider: 'claude', models: [{ id: 'opus' }, { id: 'sonnet' }], efforts: [], source: 'builtin' };

  it('collects families in a fixed order (familiesForLead remains backward-compatible)', () => {
    const copilot: ProviderModels = {
      provider: 'copilot',
      models: [{ id: 'default' }, { id: 'gpt-6-sol' }, { id: 'composer-1' }, { id: 'claude-sonnet-5-5' }],
      efforts: [],
      source: 'cli',
    };
    expect(familiesForLead({ available: ['claude'], catalog: [claude, copilot] })).toEqual(['claude']);
    expect(familiesForLead({ available: ['copilot', 'claude'], catalog: [claude, copilot] })).toEqual(['claude', 'gpt', 'composer']);
    expect(familiesForLead({ available: [], catalog: [copilot] })).toEqual(['claude', 'gpt', 'gemini', 'grok', 'muse', 'composer']);
  });

  it('collects extend deltas with their parent family, and standalone replace guides without pulling in generic open fallback', () => {
    const localOnly: ProviderModels = {
      provider: 'opencode',
      models: [
        { id: 'homelab/qwen3-coder', endpoint: 'homelab' },
        { id: 'homelab/deepseek-r1', endpoint: 'homelab' },
      ],
      efforts: [],
      source: 'cli',
    };
    expect(guidesForLead({ available: ['opencode'], catalog: [localOnly] })).toEqual({
      families: [],
      extended: [],
      standalone: ['open-qwen-coder', 'open-deepseek-reasoner'],
    });
    // Mixing a standalone open-weight model with an unknown local model includes both standalone and generic open fallback.
    const mixed: ProviderModels = {
      ...localOnly,
      models: [...localOnly.models, { id: 'homelab/my-finetune', endpoint: 'homelab' }],
    };
    expect(guidesForLead({ available: ['opencode'], catalog: [mixed] })).toEqual({
      families: ['open'],
      extended: [],
      standalone: ['open-qwen-coder', 'open-deepseek-reasoner'],
    });
    // Extended proprietary models always include their parent family.
    expect(guidesForLead({ available: ['claude'], catalog: [claude] })).toEqual({
      families: ['claude'],
      extended: ['claude-opus', 'claude-sonnet'],
      standalone: [],
    });
  });

  it("uses a CLI's own family when it lists none of its own models, and none for a CLI with no family of its own", () => {
    expect(familiesForLead({ available: ['codex', 'antigravity', 'muse'], catalog: [] })).toEqual(['gpt', 'gemini', 'muse']);
    expect(familiesForLead({ available: ['copilot', 'opencode'], catalog: [] })).toEqual([]);
    const failed: ProviderModels = {
      provider: 'codex',
      models: [{ id: 'homelab/qwen3-coder', endpoint: 'homelab' }],
      efforts: [],
      source: 'builtin',
    };
    expect(familiesForLead({ available: ['codex'], catalog: [failed] })).toEqual(['gpt', 'open']);
    expect(guidesForLead({ available: ['codex'], catalog: [failed] })).toEqual({
      families: ['gpt'],
      extended: [],
      standalone: ['open-qwen-coder'],
    });
    expect(unlistedFamily('codex', failed)).toBe('gpt');
    expect(unlistedFamily('codex', { models: [{ id: 'gpt-5.4' }] })).toBeUndefined();
    expect(unlistedFamily('copilot', { models: [] })).toBeUndefined();
  });

  it("follows a CLI's endpoint models and an open agent's backends", () => {
    const withEndpoint: ProviderModels = { ...claude, models: [...claude.models, { id: 'homelab/my-finetune', endpoint: 'homelab' }] };
    expect(familiesForLead({ available: ['claude'], catalog: [withEndpoint] })).toEqual(['claude', 'open']);
    const gateway: ProviderModels = { ...claude, models: [{ id: 'opus' }, { id: 'qwen-box/claude-sonnet-5', endpoint: 'qwen-box' }] };
    expect(familiesForLead({ available: ['claude'], catalog: [gateway] })).toEqual(['claude']);
    const goose: ProviderModels = {
      provider: 'goose',
      models: [{ id: 'xai/grok-4.3' }, { id: 'homelab/muse-glimmer-30b-nvfp4' }, { id: 'homelab/tiny' }],
      efforts: [],
      source: 'cli',
    };
    expect(familiesForLead({ available: ['goose'], catalog: [goose] })).toEqual(['grok', 'open']);
    expect(
      familiesForLead({ available: ['goose'], catalog: [{ ...goose, models: [{ id: 'openai/gpt-5.4' }, { id: 'xai/unnamed-1' }] }] }),
    ).toEqual(['gpt', 'grok']);
  });

  it('reads the models of the account new members get, and the default it runs', () => {
    const other: ProviderModels = {
      provider: 'codex',
      account: 'work',
      models: [{ id: 'gpt-5.4' }],
      efforts: [],
      defaultModel: 'homelab/qwen3-coder',
      source: 'cli',
    };
    const mine: ProviderModels = { provider: 'codex', models: [{ id: 'gpt-5.4' }], efforts: [], source: 'cli' };
    expect(familiesForLead({ available: ['codex'], catalog: [mine, other], accounts: { codex: ['work'] } })).toEqual(['gpt', 'open']);
    expect(guidesForLead({ available: ['codex'], catalog: [mine, other], accounts: { codex: ['work'] } })).toEqual({
      families: ['gpt'],
      extended: ['gpt-5-core'],
      standalone: ['open-qwen-coder'],
    });
    expect(familiesForLead({ available: ['codex'], catalog: [mine, other], accounts: { codex: [''] } })).toEqual(['gpt']);
  });
});

describe('the rendered guides the lead reads', () => {
  const familyLine = (f: ModelFamily, edits = true) => `- ${ROLE_GUIDES[f].label} (${ROLE_GUIDES[f].about}): ${ROLE_GUIDES[f].text(edits)}`;

  it('renders selected families in fixed order and supports plain family arrays', () => {
    const text = roleGuidesForLead(['open', 'claude'], 'edit');
    expect(text).toContain('follow the guide that model is marked with above ("guide: …")');
    expect(text).toContain('A model marked with none (such as Auto, which picks a model by itself) follows none of them.');
    expect(text).toContain(`${familyLine('claude')}\n${familyLine('open')}\n`);
    for (const f of ['gpt', 'gemini', 'grok', 'muse', 'composer'] as const) expect(text).not.toContain(ROLE_GUIDES[f].about);
    for (const f of Object.keys(ROLE_GUIDES) as ModelFamily[]) expect(guideMark(f)).toBe(`guide: ${ROLE_GUIDES[f].label}`);
  });

  it('renders nested extend notes with explicit priority, standalone guides before open fallback, and omits unused guides', () => {
    const text = roleGuidesForLead(
      {
        families: ['claude', 'open'],
        extended: ['claude-haiku'],
        standalone: ['open-qwen-coder'],
      },
      'edit',
    );
    expect(text).toContain("Harness Relay's rules above");
    expect(text).toContain('a specific model note ("Family > Model") overrides or narrows its family guide wherever they differ');
    const claudeIdx = text.indexOf(familyLine('claude'));
    const haikuIdx = text.indexOf(`  - Claude > Haiku: ${MODEL_GUIDES['claude-haiku'].text(true)}`);
    const qwenIdx = text.indexOf(`- Qwen3-Coder (Alibaba): ${MODEL_GUIDES['open-qwen-coder'].text(true)}`);
    const openIdx = text.indexOf(familyLine('open'));
    expect(claudeIdx).toBeGreaterThan(-1);
    expect(haikuIdx).toBeGreaterThan(claudeIdx);
    expect(qwenIdx).toBeGreaterThan(haikuIdx);
    expect(openIdx).toBeGreaterThan(qwenIdx);
    expect(text).not.toContain('Claude > Opus');
    expect(text).not.toContain('DeepSeek Reasoner');
  });

  it('emits nothing when no family or standalone guide is known, and omits Family > Model priority text if no extended note is rendered', () => {
    expect(roleGuidesForLead([], 'full')).toBe('');
    expect(roleGuidesForLead({ families: [], extended: [], standalone: [] }, 'full')).toBe('');
    const orphaned = roleGuidesForLead({ families: ['gpt'], extended: ['claude-haiku'], standalone: [] }, 'edit');
    expect(orphaned).not.toContain('Family > Model');
    expect(orphaned).not.toContain('Claude > Haiku');
  });

  it('asks for edits only when the team may edit, across every family and model guide', () => {
    const allFamilies = Object.keys(ROLE_GUIDES) as ModelFamily[];
    const allExtended = (Object.keys(MODEL_GUIDES) as ModelGuideId[]).filter((id) => MODEL_GUIDES[id].mode === 'extend');
    const allStandalone = (Object.keys(MODEL_GUIDES) as ModelGuideId[]).filter((id) => MODEL_GUIDES[id].mode === 'replace');
    const all = { families: allFamilies, extended: allExtended, standalone: allStandalone };
    const readOnly = roleGuidesForLead(all, 'read-only');
    const editable = roleGuidesForLead(all, 'edit');
    const full = roleGuidesForLead(all, 'full');
    for (const asks of [
      'Ask for the action itself',
      'make the changes itself',
      'the files it may change',
      'state explicit edit boundaries',
      'a failing test to make pass',
      'may over-refactor nearby code',
      'make targeted edits with its tools',
      'exact edit scope',
      'before multi-file edits',
      'to run after each change',
      'edit with its tools and verify via tests',
      'direct tool edits and verification',
    ]) {
      expect(readOnly, asks).not.toContain(asks);
      expect(editable, asks).toContain(asks);
      expect(full, asks).toContain(asks);
    }
    expect(readOnly).toContain('Tell it to read the files it needs with its tools instead of guessing.');
  });

  it('keeps every family guide, extend delta, and standalone guide short', () => {
    for (const [f, guide] of Object.entries(ROLE_GUIDES))
      for (const edits of [true, false]) expect(guide.text(edits).split(/\s+/).length, f).toBeLessThanOrEqual(110);
    for (const [id, guide] of Object.entries(MODEL_GUIDES)) {
      const cap = guide.mode === 'extend' ? 45 : 75;
      for (const edits of [true, false]) expect(guide.text(edits).split(/\s+/).length, id).toBeLessThanOrEqual(cap);
    }
  });

  it('covers every CLI with a family of its own', () => {
    expect(PROVIDERS.filter((p) => unlistedFamily(p, undefined))).toEqual(['claude', 'codex', 'grok', 'antigravity', 'muse']);
  });
});
