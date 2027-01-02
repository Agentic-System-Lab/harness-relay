import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, TeamPlan } from '../src/shared/types';
import { MessageItem } from '../src/web/components/MessageItem';
import { I18nProvider, currentLang, loadMessages } from '../src/web/i18n';

vi.mock('katex/contrib/copy-tex', () => ({}));
beforeAll(() => loadMessages(currentLang()));

function makePlanMessage(plan: Partial<TeamPlan>): ChatMessage {
  return {
    id: 'm-plan',
    author: { kind: 'system' },
    createdAt: 1,
    status: 'done',
    parts: [],
    plan: {
      status: 'ready',
      source: 'custom',
      name: 'Design review',
      reason: 'One reviewer is enough.',
      lead: { provider: 'antigravity', model: 'gemini-4-hydrogen' },
      settings: { mode: 'roundtable', rounds: 1, maxHops: 2 },
      agents: [{ id: 'a1', name: 'Claude', provider: 'claude', role: 'Review' }],
      confirmedAt: 2,
      autoConfirmed: true,
      ...plan,
    },
  };
}

function renderPlan(plan: Partial<TeamPlan>, extra: Record<string, unknown> = {}): string {
  return renderToStaticMarkup(
    createElement(
      I18nProvider,
      null,
      createElement(MessageItem as unknown as FunctionComponent<Record<string, unknown>>, {
        msg: makePlanMessage(plan),
        agents: [],
        cwd: '',
        permission: 'read-only',
        latestPlan: true,
        running: false,
        answeredBy: '@Claude',
        onConfirmPlan: async () => {},
        onDeclinePlan: async () => {},
        onSavePlan: async () => {},
        onAdjustTeam: () => {},
        ...extra,
      }),
    ),
  );
}

describe('PlanCard header and top-right Collapse layout', () => {
  it('groups the logo and title in .plan-head-title, tags the lead subtitle .plan-head-by, and places .plan-fold inside .plan-head for foldable plans', () => {
    // A foldable plan starts folded on screen and keeps its full card copy hidden inside .plan-folded-full
    // using the exact same header markup as the expanded card.
    const html = renderPlan({});
    expect(html).toContain('class="plan-head"');
    expect(html).toContain('class="plan-head-title"');
    expect(html).toContain('class="muted small plan-head-by"');
    expect(html).toContain('Google Antigravity · gemini-4-hydrogen');
    expect(html).toContain('class="route-choice plan-fold"');
    const headStart = html.indexOf('<header class="plan-head">');
    const headEnd = html.indexOf('</header>', headStart);
    const head = html.slice(headStart, headEnd);
    expect(head.indexOf('plan-head-title')).toBeGreaterThan(-1);
    expect(head.indexOf('plan-head-by')).toBeGreaterThan(head.indexOf('plan-head-title'));
    expect(head.indexOf('plan-fold')).toBeGreaterThan(head.indexOf('plan-head-by'));
  });

  it('omits .plan-fold when awaiting confirmation or rendering a fallback explanation', () => {
    const awaiting = renderPlan({ awaitingConfirmation: true, confirmedAt: undefined, autoConfirmed: false }, { answeredBy: undefined });
    expect(awaiting).toContain('class="plan-head-title"');
    expect(awaiting).toContain('class="muted small plan-head-by"');
    expect(awaiting).not.toContain('plan-fold"');

    const fallback = renderPlan(
      { source: 'fallback', fallback: { diagnostic: 'offline' }, confirmedAt: undefined, autoConfirmed: false },
      { answeredBy: undefined },
    );
    expect(fallback).toContain('class="plan-head-title"');
    expect(fallback).not.toContain('plan-head-by');
    expect(fallback).not.toContain('plan-fold"');
  });

  it('pins .plan-fold to top-right across widths via CSS Grid + container query and gives coarse pointers 44px ::after touch reach', () => {
    const css = readFileSync(join(__dirname, '../src/web/styles.css'), 'utf8');
    expect(css).toContain('.plan-card:has(> .plan-head > .plan-fold)');
    expect(css).toContain('container-type: inline-size;');
    expect(css).toContain('container-name: plan-card;');
    expect(css).toContain('.plan-head:has(> .plan-fold)');
    expect(css).toContain('grid-template-columns: auto minmax(0, 1fr) auto;');
    expect(css).toContain('grid-column: -2 / -1;');
    expect(css).toContain('grid-row: 1;');
    expect(css).toContain('justify-self: end;');
    expect(css).toContain('@container plan-card (max-width: 560px)');
    expect(css).toContain('.route-choice:not(.composer-context .route-choice):not(.plan-fold)');
    expect(css).toContain('.plan-head .plan-fold::after');
    expect(css).toContain('width: max(44px, calc(100% + 16px));');
    expect(css).toContain('height: 44px;');
  });
});
