import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, expect, it, vi } from 'vitest';
import { Markdown } from '../src/web/components/Markdown';
import { loadMath } from '../src/web/components/MathTex';
import { I18nProvider, currentLang, currentMessages, loadMessages } from '../src/web/i18n';

// KaTeX cannot be loaded, as in a page left open across an update whose parts the new version replaced.
vi.mock('katex/contrib/copy-tex', () => {
  throw new Error('Failed to fetch dynamically imported module');
});

beforeAll(() => loadMessages(currentLang()));

const html = (text: string) => renderToStaticMarkup(createElement(I18nProvider, null, createElement(Markdown, { text, mentions: [] })));

it('shows a formula as its source when KaTeX cannot be loaded, and says so, as it does for one it cannot typeset', async () => {
  // It fails as a lazy part does when the page's version is gone; the page shows the sources, and
  // reloads nothing (as for a Mermaid diagram), and every formula after it says so at once.
  await expect(loadMath()).rejects.toThrow();
  const failed = currentMessages().message.mathFailed;
  expect(html('where $r$ is the rate, at $5 and $10')).toContain(
    `where <code class="math-source" title="${failed}">r</code> is the rate, at $5 and $10`,
  );
  expect(html('$$\nx^2\n$$')).toContain(
    `<span class="math math-display math-source"><code>x^2</code><span class="math-note">${failed}</span></span>`,
  );
});
