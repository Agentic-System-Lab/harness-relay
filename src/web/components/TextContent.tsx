import { useRef, type ReactNode } from 'react';
import { FILE_LIMITS, type FilePreview } from '../../shared/types';
import { codeLanguage, isMarkdown } from '../files';
import { useT } from '../i18n';
import { formatBytes } from '../util';
import { CodeView } from './CodeView';
import { Markdown } from './Markdown';
import { useStackedTables } from './useStackedTables';
import '../dialogs.css';

/**
 * A text file's content: Markdown rendered (unless `source`), anything else as code; or why it is not
 * shown, with `download` beside it when it cannot be (design §11.3).
 */
export function TextContent({
  name,
  preview,
  source,
  download,
}: {
  name: string;
  preview: FilePreview;
  source: boolean;
  download?: ReactNode;
}) {
  const t = useT();
  const doc = useRef<HTMLDivElement>(null);
  // Measured again for another file, and when the Markdown is shown again after its source.
  useStackedTables(doc, source ? null : preview);
  if (preview.kind !== 'text')
    return (
      <div className="preview-empty preview-unshown">
        <p className="muted">{t.files.binary}</p>
        {download}
      </div>
    );
  if (!preview.text) return <p className="muted preview-empty">{t.files.emptyFile}</p>;
  return (
    <>
      {preview.truncated && <p className="warn-line small">{t.files.truncatedText(formatBytes(FILE_LIMITS.maxPreviewBytes))}</p>}
      {isMarkdown(name) && !source ? (
        <div className="preview-markdown" ref={doc}>
          <Markdown text={preview.text} />
        </div>
      ) : (
        <CodeView text={preview.text} language={codeLanguage(name)} />
      )}
    </>
  );
}
