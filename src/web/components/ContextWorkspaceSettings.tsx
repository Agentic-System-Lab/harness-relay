import { useEffect, useState } from 'react';
import type { ContextWorkspaceSettingsView } from '../../shared/types';
import { api } from '../api';
import { useT } from '../i18n';
import { LibraryCategory } from './ToolsSettings';

/**
 * Settings → Advanced → Tool library → Context workspace (`src/server/contextWorkspace.ts`), a row of
 * its own with its own link (#/settings/tools/context): whether members get the tools that keep long
 * output, files and web pages out of their context windows (`context_index`, `context_search`,
 * `context_fetch`, `context_list`, and `context_run` in Harness Relay's own sandbox). On by default.
 * Where that sandbox cannot start, a line says commands cannot run here; the rest still works.
 */
export function ContextWorkspaceSection() {
  const t = useT();
  const c = t.tools.contextWorkspace;
  const [view, setView] = useState<ContextWorkspaceSettingsView>();
  const [on, setOn] = useState(true);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');

  const show = (v: ContextWorkspaceSettingsView) => {
    setView(v);
    setOn(v.on);
  };
  useEffect(() => {
    api.contextWorkspaceSettings().then(show, (e: Error) => setError(e.message));
  }, []);

  const changed = Boolean(view) && on !== view!.on;
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      show(await api.updateContextWorkspaceSettings(on));
      setDone(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <LibraryCategory item="context" title={c.title} hint={t.tools.categories.context}>
      <p className="muted small">{c.hint}</p>
      {view?.sandboxUnavailable && <p className="warn-line">{c.sandboxNote(view.sandboxUnavailable)}</p>}
      {view?.source === 'env' && <p className="muted small">{c.fromEnv}</p>}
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
        <span>{c.label}</span>
      </label>
      <div className="labs-tradeoffs">
        <div>
          <strong className="small">{c.goodFor}</strong>
          <ul className="small">
            {c.good.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
        <div>
          <strong className="small">{c.tradeoffs}</strong>
          <ul className="small">
            {c.costs.map((item) => (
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
