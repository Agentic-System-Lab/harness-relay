import { useMemo, type CSSProperties } from 'react';
import { lineCount } from '../files';
import { codeLinesHtml } from '../highlight';

/** Highlighting a very long file would hold up the page; past this it is shown as plain text. */
const HIGHLIGHT_MAX_CHARS = 200_000;

/**
 * Text with line numbers, highlighted when the language is known and the file is not too long. A long line wraps
 * under its number, so nothing scrolls sideways (design language 10.3); the numbers are drawn by the page
 * (`.code-line::before`), so they are not in the text a reader selects, copies or hears.
 */
export function CodeView({ text, language }: { text: string; language?: string }) {
  const { html, highlighted } = useMemo(() => {
    const lang = language && text.length <= HIGHLIGHT_MAX_CHARS ? language : undefined;
    try {
      // Escaped text in <span class="hljs-…"> and <span class="code-line"> elements only (codeLinesHtml).
      return codeLinesHtml(text, lang);
    } catch {
      return codeLinesHtml(text);
    }
  }, [text, language]);
  // The numbers' column is as wide as the last one (in the monospace font's digits).
  const digits = String(Math.max(1, lineCount(text))).length;
  return (
    <div className="code-view">
      <pre
        className={highlighted ? 'code-text hljs' : 'code-text'}
        style={{ '--digits': digits } as CSSProperties}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  );
}
