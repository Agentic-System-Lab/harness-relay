import { describe, expect, it } from 'vitest';
import { PROVIDERS } from '../src/shared/types';
import {
  APPS_ITEMS,
  CATEGORY_SECTIONS,
  LIBRARY_ITEMS,
  PROJECT_SECTIONS,
  SETTINGS_CATEGORIES,
  SETTINGS_SECTIONS,
  categoryOf,
  hashFor,
  isCategory,
  itemHref,
  itemId,
  itemTab,
  routeFromHash,
  sectionId,
  settingsHref,
} from '../src/web/route';

describe('client routes', () => {
  it('reads the hash', () => {
    expect(routeFromHash('')).toEqual({ page: 'home' });
    expect(routeFromHash('#/')).toEqual({ page: 'home' });
    expect(routeFromHash('#/new')).toEqual({ page: 'new' });
    // A route this version does not know opens the home page.
    expect(routeFromHash('#/nope')).toEqual({ page: 'home' });
    expect(routeFromHash('#/c/abc')).toEqual({ page: 'chat', id: 'abc' });
    expect(routeFromHash('#/c/abc/brief')).toEqual({ page: 'chat', id: 'abc', brief: true });
    expect(routeFromHash('#/c/abc/msg-1')).toEqual({ page: 'chat', id: 'abc', messageId: 'msg-1' });
    expect(routeFromHash('#/c/abc/msg%201')).toEqual({ page: 'chat', id: 'abc', messageId: 'msg 1' });
    expect(routeFromHash('#/c/abc/%E0%A4%A')).toEqual({ page: 'chat', id: 'abc' });
    expect(routeFromHash('#/c/abc/')).toEqual({ page: 'chat', id: 'abc' });
    expect(routeFromHash('#/c/')).toEqual({ page: 'home' });
    expect(routeFromHash('#/schedule')).toEqual({ page: 'schedule' });
    // New project: a page of its own, as New chat and New automation are.
    expect(routeFromHash('#/new-project')).toEqual({ page: 'newProject' });
    // A project's page, or the page at one of its sections (a reply's Board link); an unknown one, or its
    // overview, opens the page at its top.
    expect(routeFromHash('#/task/g1')).toEqual({ page: 'task', id: 'g1' });
    expect(routeFromHash('#/task/g1/board')).toEqual({ page: 'task', id: 'g1', section: 'board' });
    expect(routeFromHash('#/task/g1/threads')).toEqual({ page: 'task', id: 'g1', section: 'threads' });
    expect(routeFromHash('#/task/g1/adjustments')).toEqual({ page: 'task', id: 'g1', adjustments: true });
    expect(routeFromHash('#/task/a%2Fb/adjustments')).toEqual({ page: 'task', id: 'a/b', adjustments: true });
    expect(hashFor({ page: 'task', id: 'a/b', adjustments: true })).toBe('#/task/a%2Fb/adjustments');
    expect(routeFromHash('#/task/g1/pending/7')).toEqual({ page: 'task', id: 'g1', section: 'pending', pendingSeq: 7 });
    expect(hashFor({ page: 'task', id: 'g1', section: 'pending', pendingSeq: 7 })).toBe('#/task/g1/pending/7');
    expect(routeFromHash('#/task/g1/pending/ledger/pl_123')).toEqual({
      page: 'task',
      id: 'g1',
      section: 'pending',
      pendingLedgerId: 'pl_123',
    });
    expect(routeFromHash('#/task/a%2Fb/pending/ledger/pl%2F1')).toEqual({
      page: 'task',
      id: 'a/b',
      section: 'pending',
      pendingLedgerId: 'pl/1',
    });
    expect(hashFor({ page: 'task', id: 'a/b', section: 'pending', pendingLedgerId: 'pl/1' })).toBe('#/task/a%2Fb/pending/ledger/pl%2F1');
    expect(routeFromHash('#/task/g1/overview')).toEqual({ page: 'task', id: 'g1' });
    expect(routeFromHash('#/task/g1/nope')).toEqual({ page: 'task', id: 'g1' });
    expect(routeFromHash('#/task/g%201/board')).toEqual({ page: 'task', id: 'g 1', section: 'board' });
    // A trailing slash or more after the section: the page's top; a slash inside the id stays in it.
    expect(routeFromHash('#/task/g1/')).toEqual({ page: 'task', id: 'g1' });
    expect(routeFromHash('#/task/g1/board/x')).toEqual({ page: 'task', id: 'g1' });
    expect(routeFromHash('#/task/a%2Fb/board')).toEqual({ page: 'task', id: 'a/b', section: 'board' });
    expect(hashFor({ page: 'task', id: 'a/b', section: 'board' })).toBe('#/task/a%2Fb/board');
    expect(routeFromHash('#/task//board')).toEqual({ page: 'home' });
    expect(routeFromHash('#/task/%E0%A4%A/board')).toEqual({ page: 'home' });
    expect(routeFromHash('#/settings')).toEqual({ page: 'settings' });
    expect(routeFromHash('#/settings/tools')).toEqual({ page: 'settings', section: 'tools' });
    expect(routeFromHash('#/settings/codex')).toEqual({ page: 'settings', section: 'codex' });
    // An unknown section opens the page at its top.
    expect(routeFromHash('#/settings/nope')).toEqual({ page: 'settings' });
  });

  it('writes it back the same way', () => {
    for (const hash of [
      '#/',
      '#/new',
      '#/schedule',
      '#/new-project',
      '#/c/abc',
      '#/c/abc/brief',
      '#/c/abc/msg-1',
      '#/task/g1',
      '#/task/g1/adjustments',
      ...PROJECT_SECTIONS.filter((s) => s !== 'overview').map((s) => `#/task/g1/${s}`),
      '#/settings',
      ...SETTINGS_SECTIONS.map((s) => `#/settings/${s}`),
    ]) {
      expect(hashFor(routeFromHash(hash))).toBe(hash);
    }
    expect(settingsHref('lead')).toBe('#/settings/lead');
    // Common apps and the tool library are cards of their own now, in Apps and in Advanced.
    expect(sectionId('tools')).toBe('settings-tools');
    expect(sectionId('apps')).toBe('settings-apps');
    expect(sectionId('templates')).toBe('settings-templates');
    // The agents' menu and old Environment variables links: the members' list.
    expect(sectionId('agents')).toBe('settings-overview');
    expect(sectionId('env')).toBe('settings-overview');
    expect(hashFor(routeFromHash('#/settings/tools'))).toBe('#/settings/tools');
    expect(hashFor(routeFromHash('#/settings/tour'))).toBe('#/settings/tour');
    expect(hashFor(routeFromHash('#/settings/agents'))).toBe('#/settings/agents');
    expect(hashFor(routeFromHash('#/settings/env'))).toBe('#/settings/env');
    expect(sectionId('tour')).toBe('settings-tour');
    expect(sectionId('voice')).toBe('settings-voice');
  });

  it('opens each row of Apps and tools at its own address, on its own tab', () => {
    // Common apps' rows in page order, then the tool library's parts.
    expect(APPS_ITEMS).toEqual([
      'mail',
      'calendar',
      'teams',
      'slack',
      'drive',
      'notion',
      'heptabase',
      'obsidian',
      'github',
      'browser',
      'computer',
    ]);
    expect(LIBRARY_ITEMS).toEqual(['mcp', 'skills', 'memory', 'jobs', 'ui', 'cost', 'guard', 'hooks', 'checks']);
    expect(itemHref('computer')).toBe('#/settings/apps/computer');
    expect(itemHref('mcp')).toBe('#/settings/tools/mcp');
    expect(itemHref('jobs')).toBe('#/settings/tools/jobs');
    expect(itemHref('ui')).toBe('#/settings/tools/ui');
    expect(routeFromHash('#/settings/apps/computer')).toEqual({ page: 'settings', section: 'apps', item: 'computer' });
    expect(routeFromHash('#/settings/tools/hooks')).toEqual({ page: 'settings', section: 'tools', item: 'hooks' });
    const ids = new Set<string>();
    for (const item of [...APPS_ITEMS, ...LIBRARY_ITEMS]) {
      const tab = itemTab(item);
      expect(tab).toBe((APPS_ITEMS as readonly string[]).includes(item) ? 'apps' : 'tools');
      expect(routeFromHash(itemHref(item))).toEqual({ page: 'settings', section: tab, item });
      expect(hashFor(routeFromHash(itemHref(item)))).toBe(itemHref(item));
      // Its element, apart from the card's and its tab's.
      expect(itemId(item)).toBe(`settings-${tab}-${item}`);
      ids.add(itemId(item));
    }
    expect(ids.size).toBe(APPS_ITEMS.length + LIBRARY_ITEMS.length);
    expect(ids.has(sectionId('apps'))).toBe(false);
    expect(ids.has('settings-tools')).toBe(false);
    // A row this version does not have, a row of the other tab, or more after a row: the card alone.
    expect(routeFromHash('#/settings/apps/nope')).toEqual({ page: 'settings', section: 'apps' });
    expect(routeFromHash('#/settings/tools/computer')).toEqual({ page: 'settings', section: 'tools' });
    expect(routeFromHash('#/settings/apps/mcp')).toEqual({ page: 'settings', section: 'apps' });
    expect(routeFromHash('#/settings/apps/computer/more')).toEqual({ page: 'settings', section: 'apps' });
    expect(routeFromHash('#/settings/apps/')).toEqual({ page: 'settings', section: 'apps' });
    // Other cards have no rows of their own.
    expect(routeFromHash('#/settings/lead/computer')).toEqual({ page: 'settings', section: 'lead' });
    expect(routeFromHash('#/settings/nope/computer')).toEqual({ page: 'settings' });
  });

  it('puts every card in one of seven categories, every CLI under Members, templates under Teams, and Plan & license below Advanced', () => {
    expect(SETTINGS_CATEGORIES).toEqual(['members', 'teams', 'apps', 'notifications', 'appearance', 'advanced', 'plan']);
    expect(CATEGORY_SECTIONS).toEqual({
      // The model connections after the members: the open agents run on them, and the others on their endpoints too.
      members: [
        'members',
        'overview',
        'lead',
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
        'custom-acp',
        'backends',
      ],
      teams: ['teams', 'templates'],
      apps: ['apps', 'tools'],
      notifications: ['notifications', 'home-screen'],
      appearance: ['appearance', 'language', 'theme'],
      // The version and the default folder first, Labs last (Environment variables live on each member's card).
      advanced: [
        'advanced',
        'version',
        'cwd',
        'voice',
        'tts',
        'sandboxes',
        'limits',
        'handoffs',
        'channels',
        'sessions',
        'remote-preview',
        'publish',
        'shares',
        'browsers',
        'labs',
      ],
      plan: ['plan'],
    });
    for (const p of PROVIDERS) expect(categoryOf(p), p).toBe('members');
    // Each card once, each category's own name first in it.
    expect(new Set(SETTINGS_SECTIONS).size).toBe(SETTINGS_SECTIONS.length);
    for (const c of SETTINGS_CATEGORIES) {
      expect(CATEGORY_SECTIONS[c][0]).toBe(c);
      expect(isCategory(c)).toBe(true);
      for (const s of CATEGORY_SECTIONS[c]) expect(categoryOf(s), s).toBe(c);
    }
    expect(isCategory('lead')).toBe(false);
    expect(isCategory('templates')).toBe(false);
    expect(isCategory('tour')).toBe(false);
    expect(categoryOf('templates')).toBe('teams');
    expect(categoryOf('tour')).toBe('members');
    expect(routeFromHash('#/settings/teams')).toEqual({ page: 'settings', section: 'teams' });
    expect(routeFromHash('#/settings/templates')).toEqual({ page: 'settings', section: 'templates' });
    expect(routeFromHash('#/settings/tour')).toEqual({ page: 'settings', section: 'tour' });
    // The page opens on Members, as do the links to the agents' menu; a row of the tool library opens Tools (`apps`).
    expect(categoryOf(undefined)).toBe('members');
    expect(categoryOf('agents')).toBe('members');
    expect(categoryOf('env')).toBe('members');
    const tools = routeFromHash(itemHref('mcp'));
    expect(tools.page === 'settings' && categoryOf(tools.section)).toBe('apps');
    const apps = routeFromHash(itemHref('mail'));
    expect(apps.page === 'settings' && categoryOf(apps.section)).toBe('apps');
  });
});
