import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../src/shared/types';
import {
  autoOpenHtmlArtifact,
  collectArtifacts,
  extractFencedArtifacts,
  followArtifactUpdate,
  htmlWidgetArtifactKey,
  inlineBlockArtifactKey,
  isSvgBlock,
  normalizeSvgSource,
  stepZoom,
  svgDataUrl,
} from '../src/web/artifacts';

const DEFAULTS = { html: 'Interactive view', svg: 'Illustration', mermaid: 'Diagram' };

function agentMsg(id: string, parts: ChatMessage['parts'], opts: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id,
    author: { kind: 'agent', agentId: 'a1' },
    agentName: opts.agentName ?? 'Claude',
    parts,
    status: opts.status ?? 'done',
    createdAt: opts.createdAt ?? 1000,
    ...opts,
  };
}

describe('artifacts — collection, version grouping, SVG normalization, and auto-follow', () => {
  it('normalizes standalone SVG markup into script-free data URLs and rejects invalid or oversized input', () => {
    const raw = '<svg viewBox="0 0 100 50"><rect width="100" height="50" fill="#2563eb"/></svg>';
    const norm = normalizeSvgSource(raw);
    expect(norm).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(norm).toContain('width="100"');
    expect(norm).toContain('height="50"');
    expect(svgDataUrl(raw)?.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
    expect(isSvgBlock('svg', raw)).toBe(true);
    expect(isSvgBlock('xml', `<?xml version="1.0"?>\n${raw}`)).toBe(true);
    expect(isSvgBlock('xml', '<root><child/></root>')).toBe(false);
    expect(normalizeSvgSource('<div>not svg</div>')).toBeUndefined();
    expect(normalizeSvgSource('<svg><rect/></svg')).toBeUndefined();
  });

  it('extracts fenced svg and mermaid blocks with explicit id and title metadata', () => {
    const md = [
      'Here is a diagram:',
      '```mermaid id="arch" title="System Flow"',
      'flowchart LR',
      '  A --> B',
      '```',
      '',
      'And a vector graphic:',
      '```svg id="badge"',
      '<!-- title: Status Badge -->',
      '<svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="8"/></svg>',
      '```',
      '',
      '```mermaid',
      '---',
      'title: Sequence',
      '---',
      'sequenceDiagram',
      '  A->>B: hi',
      '```',
    ].join('\n');

    const extracted = extractFencedArtifacts(md);
    expect(extracted).toHaveLength(3);
    expect(extracted[0]).toMatchObject({ kind: 'mermaid', artifactId: 'arch', title: 'System Flow' });
    expect(extracted[1]).toMatchObject({ kind: 'svg', artifactId: 'badge', title: 'Status Badge' });
    expect(extracted[2]).toMatchObject({ kind: 'mermaid', title: 'Sequence' });
  });

  it('groups iterations across turns by artifactId, file path, or normalized title, and keeps untitled blocks separate', () => {
    const messages: ChatMessage[] = [
      agentMsg('m1', [{ type: 'html-widget', id: 'widget_0', artifactId: 'calc', title: 'Loan Calc', html: '<h1>v1</h1>' }], {
        agentName: 'Claude',
        createdAt: 1,
      }),
      agentMsg('m2', [{ type: 'html-widget', id: 'widget_0', artifactId: 'calc', title: 'Loan Calculator Pro', html: '<h1>v2</h1>' }], {
        agentName: 'Codex',
        createdAt: 2,
      }),
      agentMsg('m3', [{ type: 'html-widget', id: 'widget_0', title: 'Sort Demo', html: '<div>1</div>' }], {
        agentName: 'Claude',
        createdAt: 3,
      }),
      agentMsg('m4', [{ type: 'html-widget', id: 'widget_0', title: 'sort   demo', html: '<div>2</div>' }], {
        agentName: 'Grok',
        createdAt: 4,
      }),
      agentMsg('m5', [{ type: 'text', text: '```svg\n<svg viewBox="0 0 10 10"><rect width="5" height="5"/></svg>\n```' }], {
        createdAt: 5,
      }),
      agentMsg('m6', [{ type: 'text', text: '```svg\n<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>\n```' }], {
        createdAt: 6,
      }),
      // Streaming reply must be ignored until done
      agentMsg('m7', [{ type: 'html-widget', id: 'widget_0', artifactId: 'calc', title: 'v3 wip', html: '<h1>wip</h1>' }], {
        status: 'streaming',
        createdAt: 7,
      }),
    ];

    const col = collectArtifacts(messages, DEFAULTS);
    expect(col.groups).toHaveLength(4);

    // Explicit artifactId grouped even though title changed from "Loan Calc" -> "Loan Calculator Pro"
    const calcGroup = col.groups[0]!;
    expect(calcGroup.title).toBe('Loan Calculator Pro');
    expect(calcGroup.versions.map((v) => [v.version, v.agentName])).toEqual([
      [1, 'Claude'],
      [2, 'Codex'],
    ]);
    expect(calcGroup.latest.key).toBe(htmlWidgetArtifactKey('m2', 'widget_0'));

    // Normalized title grouped across turns
    const sortGroup = col.groups[1]!;
    expect(sortGroup.versions).toHaveLength(2);

    // Two untitled SVGs stay in distinct groups
    expect(col.groups[2]!.kind).toBe('svg');
    expect(col.groups[3]!.kind).toBe('svg');
    expect(col.groups[2]!.groupKey).not.toBe(col.groups[3]!.groupKey);
  });

  it('auto-follows newer versions only when viewing the latest version, and closes if the group disappears', () => {
    const v1Msg = agentMsg('m1', [{ type: 'html-widget', id: 'widget_0', artifactId: 'sim', title: 'Sim', html: '<p>v1</p>' }]);
    const v2Msg = agentMsg('m2', [{ type: 'html-widget', id: 'widget_0', artifactId: 'sim', title: 'Sim', html: '<p>v2</p>' }]);
    const v3Msg = agentMsg('m3', [{ type: 'html-widget', id: 'widget_0', artifactId: 'sim', title: 'Sim', html: '<p>v3</p>' }]);

    const col1 = collectArtifacts([v1Msg], DEFAULTS);
    const col2 = collectArtifacts([v1Msg, v2Msg], DEFAULTS);
    const col3 = collectArtifacts([v1Msg, v2Msg, v3Msg], DEFAULTS);
    const groupKey = col1.groups[0]!.groupKey;

    // Viewing latest (v1) when v2 arrives -> advances to v2
    expect(
      followArtifactUpdate(
        { key: col1.groups[0]!.latest.key, groupKey, wasLatest: true, knownLatestKey: col1.groups[0]!.latest.key },
        col2,
      ),
    ).toBe(col2.groups[0]!.latest.key);

    // Manually stepped back to v1 while v2 already existed and NO newer version arrived -> stays on v1
    expect(
      followArtifactUpdate(
        { key: col1.groups[0]!.latest.key, groupKey, wasLatest: false, knownLatestKey: col2.groups[0]!.latest.key },
        col2,
      ),
    ).toBe(col1.groups[0]!.latest.key);

    // Manually viewing v1 while v2 existed, then a brand-new v3 arrives -> advances to v3 so right panel stays synced with latest reply
    expect(
      followArtifactUpdate(
        { key: col1.groups[0]!.latest.key, groupKey, wasLatest: false, knownLatestKey: col2.groups[0]!.latest.key },
        col3,
      ),
    ).toBe(col3.groups[0]!.latest.key);

    // Group removed after edit/retry -> closes (returns null)
    const empty = collectArtifacts([], DEFAULTS);
    expect(followArtifactUpdate({ key: col1.groups[0]!.latest.key, groupKey, wasLatest: true }, empty)).toBeNull();

    // Pending panel update (user tagged a member from open artifact): follows a newly replied artifact
    // of the same kind even if the member slightly changed its title (new group), but ignores other kinds.
    const renamed = collectArtifacts(
      [
        agentMsg('m1', [{ type: 'html-widget', id: 'widget_0', title: 'Solar', html: '<p>v1</p>' }]),
        agentMsg('m2', [{ type: 'text', text: '```svg\n<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>\n```' }]),
        agentMsg('m3', [{ type: 'html-widget', id: 'widget_0', title: 'Solar (Updated)', html: '<p>v2</p>' }]),
      ],
      DEFAULTS,
    );
    const v1 = renamed.versions[0]!;
    const v2Renamed = renamed.versions[2]!;
    expect(
      followArtifactUpdate({ key: v1.key, groupKey: v1.groupKey, wasLatest: true, knownLatestKey: v1.key }, renamed, {
        kind: 'html',
        afterKey: v1.key,
      }),
    ).toBe(v2Renamed.key);
    // Without pending update, stays in v1's own group.
    expect(followArtifactUpdate({ key: v1.key, groupKey: v1.groupKey, wasLatest: true, knownLatestKey: v1.key }, renamed, null)).toBe(
      v1.key,
    );

    // Multi-artifact conversation [A1, B1]: when user is viewing A1 and sends an annotation (afterKey = B1.key),
    // must stay on A1 until a brand-new artifact actually arrives after B1.
    const twoBefore = collectArtifacts(
      [
        agentMsg('m1', [{ type: 'html-widget', id: 'widget_0', title: 'Alpha', html: '<p>a1</p>' }]),
        agentMsg('m2', [{ type: 'html-widget', id: 'widget_0', title: 'Beta', html: '<p>b1</p>' }]),
      ],
      DEFAULTS,
    );
    const a1 = twoBefore.versions[0]!;
    const b1 = twoBefore.versions[1]!;
    expect(
      followArtifactUpdate({ key: a1.key, groupKey: a1.groupKey, wasLatest: true, knownLatestKey: a1.key }, twoBefore, {
        kind: 'html',
        afterKey: b1.key,
      }),
    ).toBe(a1.key);
    const twoAfter = collectArtifacts(
      [
        agentMsg('m1', [{ type: 'html-widget', id: 'widget_0', title: 'Alpha', html: '<p>a1</p>' }]),
        agentMsg('m2', [{ type: 'html-widget', id: 'widget_0', title: 'Beta', html: '<p>b1</p>' }]),
        agentMsg('m3', [{ type: 'html-widget', id: 'widget_0', title: 'Alpha Revised', html: '<p>a2</p>' }]),
      ],
      DEFAULTS,
    );
    const a2 = twoAfter.versions[2]!;
    expect(
      followArtifactUpdate({ key: a1.key, groupKey: a1.groupKey, wasLatest: true, knownLatestKey: a1.key }, twoAfter, {
        kind: 'html',
        afterKey: b1.key,
      }),
    ).toBe(a2.key);
  });

  it('auto-opens only fresh HTML canvases on wide screens when no other panel is open', () => {
    const svgCode = '<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
    const messages: ChatMessage[] = [
      agentMsg('m1', [{ type: 'html-widget', id: 'widget_0', title: 'Old Canvas', html: '<p>old</p>' }]),
      agentMsg('m2', [{ type: 'text', text: `\`\`\`svg\n${svgCode}\n\`\`\`` }]),
      agentMsg('m3', [{ type: 'html-widget', id: 'widget_0', title: 'Fresh Canvas', html: '<p>new</p>' }]),
    ];
    const col = collectArtifacts(messages, DEFAULTS);

    // Historical message ignored
    expect(autoOpenHtmlArtifact(col, { isFresh: (id) => id === 'm2', panelOpen: false, narrow: false })).toBeUndefined();
    // Fresh HTML canvas opens on wide screen with no open panel
    expect(autoOpenHtmlArtifact(col, { isFresh: (id) => id === 'm3', panelOpen: false, narrow: false })?.title).toBe('Fresh Canvas');
    // Never opens when narrow or when another panel is open
    expect(autoOpenHtmlArtifact(col, { isFresh: (id) => id === 'm3', panelOpen: true, narrow: false })).toBeUndefined();
    expect(autoOpenHtmlArtifact(col, { isFresh: (id) => id === 'm3', panelOpen: false, narrow: true })).toBeUndefined();

    // Deterministic inline block key matches collected version
    expect(col.byKey.has(inlineBlockArtifactKey('m2', 'svg', svgCode))).toBe(true);
  });

  it('steps zoom cleanly within bounds', () => {
    expect(stepZoom(100, 1)).toBe(125);
    expect(stepZoom(100, -1)).toBe(75);
    expect(stepZoom(200, 1)).toBe(200);
    expect(stepZoom(50, -1)).toBe(50);
  });
});
