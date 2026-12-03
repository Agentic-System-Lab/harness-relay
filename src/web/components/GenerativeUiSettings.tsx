import { useEffect, useState } from 'react';
import type { GenerativeUiSettingsView } from '../../shared/types';
import { api } from '../api';
import { useT } from '../i18n';
import { LibraryCategory } from './ToolsSettings';

/**
 * Settings → Advanced → Tool library → Interactive replies (`src/shared/ui.ts`), a row of its own with its
 * own link (#/settings/tools/ui): whether members may enrich replies with declarative native UI cards
 * (`relay-ui`) and sandboxed interactive canvases (`relay-html`). On by default.
 */
export function GenerativeUiSection() {
  const t = useT();
  const g = t.tools.generativeUi;
  const [view, setView] = useState<GenerativeUiSettingsView>();
  const [on, setOn] = useState(true);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');

  const show = (v: GenerativeUiSettingsView) => {
    setView(v);
    setOn(v.on);
  };
  useEffect(() => {
    api.generativeUiSettings().then(show, (e: Error) => setError(e.message));
  }, []);

  const changed = Boolean(view) && on !== view!.on;
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      show(await api.updateGenerativeUiSettings(on));
      setDone(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <LibraryCategory item="ui" title={g.title} hint={t.tools.categories.ui}>
      <p className="muted small">{g.hint}</p>
      {view?.source === 'env' && <p className="muted small">{g.fromEnv}</p>}
      <label className="check-row">
        <input
          type="checkbox"
          checked={on}
          disabled={!view || busy}
          onChange={(e) => {
            setOn(e.target.checked);
            setDone(false);
          }}
        />
        <span>{g.label}</span>
      </label>
      <div className="labs-tradeoffs">
        <div>
          <strong className="small">{g.goodFor}</strong>
          <ul className="small">
            {g.good.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
        <div>
          <strong className="small">{g.safetyTitle}</strong>
          <ul className="small">
            {g.safety.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      </div>
      {error && <p className="error-line">{error}</p>}
      <div className="button-row">
        <span className="muted small" role="status">
          {done && !changed ? t.tools.saved : ''}
        </span>
        <button className="primary" disabled={!view || busy || !changed} onClick={() => void save()}>
          {t.common.save}
        </button>
      </div>
    </LibraryCategory>
  );
}
