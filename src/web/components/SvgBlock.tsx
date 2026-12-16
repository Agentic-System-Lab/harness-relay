import { useEffect, useMemo, useState } from 'react';
import { downloadArtifactFile, normalizeSvgSource, svgDataUrl } from '../artifacts';
import { useT } from '../i18n';
import { artifactFilename } from '../widget';
import { CodeView } from './CodeView';
import { CopyButton } from './CopyButton';

/**
 * A ```svg code block, rendered safely as a script-free `<img>` (`data:image/svg+xml`).
 * Browsers never execute scripts or load remote resources inside an SVG `<img>`.
 */
export function SvgBlock({ code, onExpand }: { code: string; onExpand?: () => void }) {
  const t = useT();
  const g = t.generativeUi;
  const [source, setSource] = useState(false);
  const [actualSize, setActualSize] = useState(false);
  const [broken, setBroken] = useState(false);

  const normalized = useMemo(() => normalizeSvgSource(code), [code]);
  const src = useMemo(() => (normalized ? svgDataUrl(normalized) : undefined), [normalized]);

  useEffect(() => {
    setBroken(false);
  }, [src]);

  if (!src || broken) {
    return (
      <div className="mermaid-block svg-block">
        <pre>
          <code className="language-svg">{code}</code>
        </pre>
        {broken && <p className="mermaid-note">{g.svgFailed}</p>}
      </div>
    );
  }

  return (
    <div className="mermaid-block svg-block">
      <div className="mermaid-bar">
        <button type="button" className="mermaid-action" onClick={() => setSource((s) => !s)} aria-pressed={source}>
          {source ? g.previewView : g.viewCode}
        </button>
        <CopyButton text={() => code} className="mermaid-action" />
        <button
          type="button"
          className="mermaid-action"
          onClick={() => downloadArtifactFile(artifactFilename(g.svgTitle, 'svg'), normalized!, 'image/svg+xml;charset=utf-8')}
        >
          {g.download}
        </button>
        {onExpand && (
          <button type="button" className="mermaid-action" onClick={onExpand}>
            {g.expandPanel}
          </button>
        )}
      </div>
      {source ? (
        <div className="ui-code-wrap">
          <CodeView text={code} language="xml" />
        </div>
      ) : (
        <div className={`mermaid-view ${actualSize ? 'actual' : ''}`}>
          <button
            type="button"
            className="mermaid-zoom"
            title={actualSize ? t.message.diagramFit : t.message.diagramActual}
            aria-pressed={actualSize}
            onClick={() => setActualSize((a) => !a)}
          >
            <img src={src} alt={g.svgTitle} onError={() => setBroken(true)} />
          </button>
        </div>
      )}
    </div>
  );
}
