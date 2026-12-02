import { useEffect, useState } from 'react';
import type { JobsSettingsView } from '../../shared/types';
import { api } from '../api';
import { useT } from '../i18n';
import { useLimits } from '../limits';
import { LibraryCategory } from './ToolsSettings';

/**
 * Settings → Advanced → Tool library → Background jobs (`src/server/jobs.ts`), a row of its own with its own link
 * (#/settings/tools/jobs): whether members of a chat that may edit files can start a long command that goes on after
 * their turn and wakes them when it ends. On by default; what it is good for, and what it costs with the limits the
 * server's environment sets (`useLimits()`). The row's own Save keeps the switch (`PUT /api/jobs/settings`).
 */
export function JobsSection() {
  const t = useT();
  const j = t.tools.jobs;
  const limits = useLimits();
  const [view, setView] = useState<JobsSettingsView>();
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');

  const show = (v: JobsSettingsView) => {
    setView(v);
    setOn(v.on);
  };
  useEffect(() => {
    api.jobsSettings().then(show, (e: Error) => setError(e.message));
  }, []);

  const changed = Boolean(view) && on !== view!.on;
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      show(await api.updateJobsSettings(on));
      setDone(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <LibraryCategory item="jobs" title={j.title} hint={t.tools.categories.jobs}>
      <p className="muted small">{j.hint}</p>
      {view?.unavailable && <p className="warn-line">{j.unavailable(view.unavailable)}</p>}
      {view?.source === 'env' && <p className="muted small">{j.fromEnv}</p>}
      <label className="check-row">
        <input
          type="checkbox"
          // Where they cannot run (native Windows), the box is not ticked, whatever the setting says.
          checked={on && !view?.unavailable}
          disabled={!view || busy || Boolean(view?.unavailable)}
          onChange={(e) => {
            setOn(e.target.checked);
            setDone(false);
          }}
        />
        <span>{j.label}</span>
      </label>
      <div className="labs-tradeoffs">
        <div>
          <strong className="small">{j.goodFor}</strong>
          <ul className="small">
            {j.good.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ul>
        </div>
        <div>
          <strong className="small">{j.tradeoffs}</strong>
          <ul className="small">
            {j
              .costs({ perChat: limits.jobsPerChat, running: limits.jobsRunning, hours: limits.jobMaxHours, wakes: limits.jobWakesInARow })
              .map((c) => (
                <li key={c}>{c}</li>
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
