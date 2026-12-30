import { describe, expect, it } from 'vitest';
import { OPEN_PROVIDERS, PROVIDERS, PROVIDER_LABEL, isOpenProvider, type ToolLibraryView } from '../src/shared/types';
import { en } from '../src/web/locales/en';
import { zhTW } from '../src/web/locales/zh-TW';
import {
  defaultOn,
  emptyLibraryText,
  givenToText,
  hasTool,
  itemsFor,
  memoryScopeChoices,
  noneForCliText,
  ownSetupText,
  setTool,
  toolItems,
  toolProviderChoices,
  toolsHintText,
} from '../src/web/tools';

const lib: ToolLibraryView = {
  relayTools: [],
  browser: {},
  gateway: { available: true },
  mcpServers: [
    { id: 'gh1', name: 'github', transport: 'stdio', command: 'x', args: [], url: '', env: [], headers: [], providers: ['claude'] },
  ],
  skills: [
    { path: '/s/commit', name: 'commit', description: '', providers: ['claude', 'codex', 'grok'] },
    { path: '/s/broken', name: 'broken', description: '', providers: [], problem: 'SKILL.md not found' },
  ],
  memory: {
    all: 'Be brief.',
    claude: '',
    codex: 'Run tests.',
    grok: '',
    antigravity: '',
    copilot: '',
    muse: '',
    opencode: '',
    goose: '',
    cline: '',
    openhands: '',
    pi: '',
  },
  secretStorage: 'keychain',
};

describe('tool picker', () => {
  const items = toolItems(lib);

  it('lists servers, skills and the memory parts that have text', () => {
    expect(items.map((i) => i.key)).toEqual(['mcp:gh1', 'skill:/s/commit', 'skill:/s/broken', 'memory', 'memory:codex']);
    expect(items.find((i) => i.key === 'skill:/s/broken')!.problem).toBe('SKILL.md not found');
  });

  it("lists Harness Relay's tool groups while the server can give them, for every CLI (an open agent's in full access)", () => {
    const withRelay = toolItems({ ...lib, relayTools: [{ group: 'browser', providers: ['claude'] }] });
    expect(withRelay.at(-1)).toEqual({ key: 'relay:browser', kind: 'relay', name: 'browser', providers: ['claude'] });
    expect(hasTool({ provider: 'claude' }, withRelay.at(-1)!)).toBe(true);
    expect(hasTool({ provider: 'codex' }, withRelay.at(-1)!)).toBe(false);
    expect(itemsFor(withRelay, 'codex').map((i) => i.key)).toContain('relay:browser');
    expect(itemsFor(withRelay, OPEN_PROVIDERS[0]!).map((i) => i.key)).toContain('relay:browser');
    expect(
      toolItems({
        ...lib,
        relayTools: [{ group: 'browser', providers: ['claude'] }],
        gateway: { available: false, reason: 'no-node' },
      }).map((i) => i.kind),
    ).not.toContain('relay');
    // A group given to no CLI is not in the library yet.
    expect(toolItems({ ...lib, relayTools: [{ group: 'mail', providers: [] }] }).map((i) => i.kind)).not.toContain('relay');
  });

  it("shows an agent only its own CLI's memory part", () => {
    expect(itemsFor(items, 'claude').map((i) => i.key)).not.toContain('memory:codex');
    expect(itemsFor(items, 'codex').map((i) => i.key)).toContain('memory:codex');
  });

  it("defaults by the agent's CLI and records only exceptions", () => {
    const github = items[0]!;
    expect(defaultOn(github, 'claude')).toBe(true);
    expect(defaultOn(github, 'codex')).toBe(false);
    const codex = { provider: 'codex' as const, tools: undefined };
    expect(hasTool(codex, github)).toBe(false);
    const on = setTool(codex, github, true);
    expect(on).toEqual({ 'mcp:gh1': true });
    expect(hasTool({ ...codex, tools: on }, github)).toBe(true);
    // Back to the default: no exception left.
    expect(setTool({ ...codex, tools: on }, github, false)).toBeUndefined();
    // Switching the agent to Claude makes the same exception the default.
    expect(setTool({ provider: 'claude', tools: on }, github, true)).toBeUndefined();
  });
});

describe("what a member's Tools say about its CLI's own setup", () => {
  const own = PROVIDERS.filter((x) => !isOpenProvider(x));

  it('says a CLI with a sign-in still loads its own setup, and where Settings lists it', () => {
    expect(own).toHaveLength(6);
    for (const p of own) {
      const cli = PROVIDER_LABEL[p];
      expect(ownSetupText(en, p)).toBe(en.team.toolsOwnSetup.own(cli));
      expect(ownSetupText(en, p)).toContain(`${cli} also loads its own setup`);
      // Settings asks each CLI about the default working directory only: a chat elsewhere may load another project's setup.
      expect(ownSetupText(en, p)).toContain(`Settings → Members → ${cli} lists what it loads in the default folder`);
      // Not "as usual": its home may be Harness Relay's or another account's, and some of it left out.
      expect(ownSetupText(en, p)).not.toContain('as usual');
      expect(ownSetupText(zhTW, p)).toBe(zhTW.team.toolsOwnSetup.own(cli));
      expect(ownSetupText(zhTW, p)).toContain(`${cli} 也會載入它自己的設定`);
      expect(ownSetupText(zhTW, p)).toContain(`「設定 → 成員 → ${cli}」列出它在預設資料夾中會載入哪些`);
      expect(ownSetupText(zhTW, p)).not.toContain('照常');
      expect(ownSetupText(zhTW, p)).toContain(`「設定 → 成員 → ${cli}」`);
    }
  });

  it('says an open agent does not read its config folder in the home folder, and where Settings lists what it does load', () => {
    for (const p of OPEN_PROVIDERS) {
      const cli = PROVIDER_LABEL[p];
      expect(ownSetupText(en, p)).toBe(en.team.toolsOwnSetup.open(cli));
      expect(ownSetupText(en, p)).toContain("a config folder of Harness Relay's own instead of its own one in your home folder");
      expect(ownSetupText(en, p)).toContain(`Settings → Members → ${cli}, for the default folder`);
      expect(ownSetupText(en, p)).not.toContain('also loads its own setup');
      // Never that its skills do not load: a project's skills do for most open agents, and Cline reads
      // the user's ~/.agents/skills too.
      expect(ownSetupText(en, p)).not.toMatch(/skill/i);
      expect(ownSetupText(zhTW, p)).toBe(zhTW.team.toolsOwnSetup.open(cli));
      expect(ownSetupText(zhTW, p)).toContain('而不是你家目錄裡它自己的那個，所以你在那裡的設定（例如 MCP 伺服器）不會被讀取');
      expect(ownSetupText(zhTW, p)).toContain(`「設定 → 成員 → ${cli}」，以預設資料夾為準`);
      expect(ownSetupText(zhTW, p)).not.toContain('照常');
      expect(ownSetupText(zhTW, p)).not.toMatch(/skill/i);
    }
  });

  it("says it while the tool library is empty or has nothing for the CLI, and in the hint over the member's items", () => {
    for (const p of PROVIDERS) {
      for (const t of [en, zhTW]) {
        const setup = ownSetupText(t, p);
        expect(emptyLibraryText(t, p)).toBe(t.team.toolsEmpty(setup));
        expect(emptyLibraryText(t, p)).toContain(setup);
        expect(noneForCliText(t, p)).toBe(t.team.toolsNoneForCli(setup));
        expect(noneForCliText(t, p)).toContain(setup);
        expect(toolsHintText(t, p)).toBe(t.team.toolsHint(setup));
        expect(toolsHintText(t, p)).toContain(setup);
      }
    }
    // The CLI's own sentence goes between the others, as each language writes sentences.
    expect(emptyLibraryText(en, 'claude')).toMatch(
      /^The tool library is empty\. Anthropic Claude Code also loads .*lists what it loads in the default folder\. Add MCP servers, skills and memory to the tool library,/,
    );
    expect(emptyLibraryText(zhTW, 'goose')).toMatch(
      /^工具庫還是空的。Goose 在 Harness Relay 裡.*「設定 → 成員 → Goose」，以預設資料夾為準。工具庫可以加入/,
    );
    expect(toolsHintText(en, 'pi')).toMatch(/own setup\. In Harness Relay, Pi runs/);
    expect(toolsHintText(zhTW, 'codex')).toMatch(/自己的設定之外。OpenAI Codex 也會載入/);
    // A library of other CLIs' memory notes only is not called empty.
    expect(noneForCliText(en, 'claude')).toMatch(
      /^The tool library has nothing for this CLI yet, only memory for other CLIs\. Anthropic Claude Code also loads /,
    );
    expect(noneForCliText(en, 'claude')).not.toContain('is empty');
    expect(noneForCliText(zhTW, 'claude')).toMatch(
      /^工具庫裡還沒有給這個 CLI 的項目，只有給其他 CLI 的記憶。Anthropic Claude Code 也會載入/,
    );
    expect(noneForCliText(zhTW, 'claude')).not.toContain('空的');
  });
});

describe('custom ACP providers in tool library UI helpers', () => {
  const custom = [
    { id: 'qwen-code', provider: 'acp:qwen-code' as const, name: 'Qwen Code' },
    { id: 'minimax', provider: 'acp:minimax' as const, name: 'MiniMax CLI' },
  ];

  it('dynamically appends configured custom ACP CLIs to provider and memory scope choices', () => {
    expect(toolProviderChoices([])).toEqual(PROVIDERS);
    expect(toolProviderChoices(custom)).toEqual([...PROVIDERS, 'acp:qwen-code', 'acp:minimax']);
    expect(memoryScopeChoices(custom)).toEqual(['all', ...PROVIDERS, 'acp:qwen-code', 'acp:minimax']);
  });

  it('formats givenToText with custom ACP display names and treats all-members strictly against dynamic choices', () => {
    const choices = toolProviderChoices(custom);
    // Built-in CLIs alone are no longer "All members" once custom ACP CLIs exist.
    expect(givenToText(PROVIDERS, en, choices, false, custom)).not.toBe(en.tools.allMembers);
    expect(givenToText(choices, en, choices, false, custom)).toBe(en.tools.allMembers);
    expect(givenToText(['claude', 'acp:qwen-code'], en, choices, false, custom)).toBe(en.tools.onlyFor('Anthropic Claude Code, Qwen Code'));
    expect(givenToText(['acp:minimax'], zhTW, choices, false, custom)).toBe(zhTW.tools.onlyFor('MiniMax CLI'));
    expect(givenToText([], en, choices, true, custom)).toBe(en.tools.onDemand);
    expect(givenToText([], en, choices, false, custom)).toBe(en.tools.offByDefault);
  });

  it('includes shared memory, custom ACP per-CLI memory, MCP, skills, and relay tools for custom ACP members', () => {
    const withCustom: ToolLibraryView = {
      ...lib,
      mcpServers: [{ ...lib.mcpServers[0]!, providers: ['claude', 'acp:qwen-code'] }],
      skills: [{ path: '/s/commit', name: 'commit', description: '', providers: ['acp:qwen-code'] }],
      relayTools: [{ group: 'browser', providers: ['acp:qwen-code'] }],
      memory: { ...lib.memory, 'acp:qwen-code': 'Custom ACP note.' },
    };
    const allItems = toolItems(withCustom);
    const qwenItems = itemsFor(allItems, 'acp:qwen-code');
    expect(qwenItems.map((i) => i.key)).toEqual(['mcp:gh1', 'skill:/s/commit', 'memory', 'memory:acp:qwen-code', 'relay:browser']);
    // Global shared memory defaults on for custom ACP members too.
    expect(
      defaultOn(
        allItems.find((i) => i.key === 'memory')!,
        'acp:qwen-code',
      ),
    ).toBe(true);
    expect(
      hasTool(
        { provider: 'acp:qwen-code' },
        allItems.find((i) => i.key === 'memory')!,
      ),
    ).toBe(true);
    expect(
      hasTool(
        { provider: 'acp:qwen-code' },
        allItems.find((i) => i.key === 'memory:acp:qwen-code')!,
      ),
    ).toBe(true);
    expect(itemsFor(allItems, 'claude').map((i) => i.key)).not.toContain('memory:acp:qwen-code');
    expect(itemsFor(allItems, 'acp:minimax').map((i) => i.key)).not.toContain('memory:acp:qwen-code');
    // Custom ACP display name is used in TeamEditor hint text.
    expect(ownSetupText(en, 'acp:qwen-code', custom)).toContain('Qwen Code');
    expect(ownSetupText(zhTW, 'acp:qwen-code', custom)).toContain('Qwen Code');
  });
});
