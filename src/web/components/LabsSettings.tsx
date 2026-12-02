import { useEffect, useState } from 'react';
import {
  LAB_MODES,
  PROVIDER_LABEL,
  type LabMode,
  type LabsView,
  type ModelBackendsView,
  type ProviderModels,
  type ProviderStatus,
} from '../../shared/types';
import { api } from '../api';
import { useT } from '../i18n';
import {
  labChoice,
  labCliAccounts,
  labCliModels,
  labConnections,
  labDraft,
  labEnvName,
  labEdited,
  labMissingAccount,
  labModelSuggestions,
  labSaves,
  labSourceKey,
  labSourceOf,
  type LabSource,
} from '../labs';
import { useLimits } from '../limits';
import { sectionId } from '../route';
import { accountName } from '../util';
import { SectionTitle } from './SectionTitle';

/**
 * Settings → Advanced → Labs: experimental features, each off until the user turns it on: the ways agents use
 * Harness Relay's own tools, one at a time (`src/server/runCode.ts`), each explained in plain words with what it
 * is good for and what it costs; and background jobs (`src/server/jobs.ts`), a switch of their own, with the
 * limits the server's environment sets (`useLimits()`). The card has one Save, at its bottom right, which sends
 * each only when it changed.
 * (Long-term memory and suggestions to explore, once here, are the lead member's now, on by default: `LeadCard` in
 * `SettingsPage.tsx`.)
 */
export function LabsCard({ providers = [], catalog = [] }: { providers?: ProviderStatus[]; catalog?: ProviderModels[] }) {
  const t = useT();
  // Background jobs' limits, as the server's environment sets them (`RELAY_JOBS_PER_CHAT` and the others).
  const limits = useLimits();
  const l = t.labs;
  const [view, setView] = useState<LabsView>();
  const [backends, setBackends] = useState<ModelBackendsView>();
  const [mode, setMode] = useState<LabMode>('off');
  const [source, setSource] = useState<LabSource>({ kind: 'connection' });
  const [model, setModel] = useState('');
  const [note, setNote] = useState<{ text: string; error?: boolean }>();
  const [busy, setBusy] = useState(false);
  // Background jobs: a switch of their own, which the card's one Save sends apart from the mode (`labSaves()`).
  const [jobs, setJobs] = useState(false);

  const show = (v: LabsView) => {
    setView(v);
    setJobs(Boolean(v.jobs));
    setMode(v.mode);
    const choice = labChoice(v.rlmModel);
    setSource(choice.source);
    setModel(choice.model);
  };
  useEffect(() => {
    api.labs().then(show, (e: Error) => setNote({ text: e.message, error: true }));
    api.backends().then(setBackends, () => undefined);
  }, []);

  const connections = labConnections(backends);
  const accounts = labCliAccounts(providers);
  const draft = labDraft(mode, model, connections, source);
  const cli = source.kind === 'cli' ? source : undefined;
  const cliAccount = cli && accounts.find((a) => a.provider === cli.provider && a.account === cli.account);
  const sourceKey = labSourceKey(source);

  // What the one Save sends: the mode when it changed (or, alone, one from the environment, kept here), and the jobs' switch when it changed.
  const saves = labSaves(view, draft, labEdited(view, draft, mode, model), jobs);
  const save = async () => {
    if (!saves) return;
    setBusy(true);
    setNote(undefined);
    try {
      let next: LabsView | undefined;
      if (saves.mode) next = await api.updateLabs(saves.mode);
      if (saves.jobs !== undefined) next = await api.updateLabsJobs(saves.jobs);
      show(next!);
      setNote({ text: l.saved });
    } catch (e) {
      setNote({ text: (e as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card labs-card" id={sectionId('labs')} aria-label={l.title}>
      <SectionTitle section="labs">{l.title}</SectionTitle>
      <p className="muted small">{l.hint}</p>

      <div className="settings-part" role="group" aria-labelledby="labs-tools-title">
        <h4 id="labs-tools-title">{l.tools.title}</h4>
        <p className="muted small">{l.tools.hint}</p>
        {view?.unavailable && <p className="warn-line">{l.unavailable(view.unavailable)}</p>}
        {view?.source === 'env' && <p className="muted small">{l.fromEnv(labEnvName(view))}</p>}

        <fieldset className="labs-options" disabled={!view || busy}>
          <legend className="visually-hidden">{l.tools.title}</legend>
          {LAB_MODES.map((m) => {
            const info = l.modes[m];
            return (
              <label key={m} className={`labs-option${mode === m ? ' on' : ''}`}>
                <input
                  type="radio"
                  name="labs-mode"
                  value={m}
                  checked={mode === m}
                  onChange={() => setMode(m)}
                  aria-labelledby={`labs-${m}-title`}
                  aria-describedby={`labs-${m}-body`}
                />
                <span className="labs-option-title" id={`labs-${m}-title`}>
                  {info.title}
                </span>
                <span className="labs-option-body" id={`labs-${m}-body`}>
                  <span className="small">{info.what}</span>
                  {'good' in info && (
                    <span className="labs-tradeoffs">
                      <span>
                        <strong className="small">{l.goodFor}</strong>
                        <ul className="small">
                          {info.good.map((g) => (
                            <li key={g}>{g}</li>
                          ))}
                        </ul>
                      </span>
                      <span>
                        <strong className="small">{l.tradeoffs}</strong>
                        <ul className="small">
                          {info.costs.map((c) => (
                            <li key={c}>{c}</li>
                          ))}
                        </ul>
                      </span>
                    </span>
                  )}
                </span>
              </label>
            );
          })}
        </fieldset>

        {mode === 'rlm' && (
          <div className="labs-model">
            <label htmlFor="labs-source" className="small">
              {l.modes.rlm.source}
            </label>
            <select
              id="labs-source"
              value={sourceKey}
              onChange={(e) => {
                const next = labSourceOf(e.target.value);
                if (labSourceKey(next) === sourceKey) return;
                setSource(next);
                setModel('');
              }}
            >
              <option value="connection">{l.modes.rlm.sourceConnection}</option>
              {accounts.map((a) => (
                <option key={`${a.provider}:${a.account}`} value={labSourceKey({ kind: 'cli', provider: a.provider, account: a.account })}>
                  {l.modes.rlm.sourceCli(
                    PROVIDER_LABEL[a.provider],
                    accounts.filter((x) => x.provider === a.provider).length > 1 ? accountName({ id: a.account, label: a.label }, t) : '',
                  ) + (a.usable ? '' : ` ${l.modes.rlm.notSignedIn}`)}
                </option>
              ))}
              {/* A saved CLI account the list no longer has (its CLI not found now): kept, so Save does not change it unseen. */}
              {cli && labMissingAccount(source, accounts) && (
                <option value={sourceKey}>{l.modes.rlm.sourceCli(PROVIDER_LABEL[cli.provider], cli.account)}</option>
              )}
            </select>
            <label htmlFor="labs-model" className="small">
              {l.modes.rlm.model}
            </label>
            <input
              id="labs-model"
              list="labs-model-suggestions"
              value={model}
              placeholder={cli ? l.modes.rlm.cliDefault : 'anthropic/claude-haiku-5-5'}
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => setModel(e.target.value)}
            />
            <datalist id="labs-model-suggestions">
              {(cli ? labCliModels(catalog, source) : labModelSuggestions(backends)).map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
            {cli ? (
              <>
                <p className="muted small">{l.modes.rlm.cliHint(PROVIDER_LABEL[cli.provider])}</p>
                {cliAccount && !cliAccount.usable && <p className="warn-line">{l.modes.rlm.cliNotReady(PROVIDER_LABEL[cli.provider])}</p>}
              </>
            ) : (
              <p className="muted small">{connections.length ? l.modes.rlm.modelHint : l.modes.rlm.noConnections}</p>
            )}
            {model.trim() && draft.problem && <p className="error-line">{l.problems[draft.problem]}</p>}
          </div>
        )}
      </div>

      <div className="settings-part" role="group" aria-labelledby="labs-jobs-title">
        <h4 id="labs-jobs-title">{l.jobs.title}</h4>
        <p className="muted small">{l.jobs.hint}</p>
        {view?.jobsUnavailable && <p className="warn-line">{l.unavailable(view.jobsUnavailable)}</p>}
        <label className={`labs-option${jobs ? ' on' : ''}`}>
          <input
            type="checkbox"
            checked={jobs}
            disabled={!view || busy || Boolean(view?.jobsUnavailable)}
            onChange={(e) => setJobs(e.target.checked)}
            aria-labelledby="labs-jobs-label"
            aria-describedby="labs-jobs-body"
          />
          <span className="labs-option-title" id="labs-jobs-label">
            {l.jobs.label}
          </span>
          <span className="labs-option-body" id="labs-jobs-body">
            <span className="labs-tradeoffs">
              <span>
                <strong className="small">{l.goodFor}</strong>
                <ul className="small">
                  {l.jobs.good.map((g) => (
                    <li key={g}>{g}</li>
                  ))}
                </ul>
              </span>
              <span>
                <strong className="small">{l.tradeoffs}</strong>
                <ul className="small">
                  {l.jobs
                    .costs({
                      perChat: limits.jobsPerChat,
                      running: limits.jobsRunning,
                      hours: limits.jobMaxHours,
                      wakes: limits.jobWakesInARow,
                    })
                    .map((c) => (
                      <li key={c}>{c}</li>
                    ))}
                </ul>
              </span>
            </span>
          </span>
        </label>
      </div>

      {/* The card's one Save, at its bottom right, below everything it saves. */}
      <div className="button-row end">
        <button className="primary" onClick={() => void save()} disabled={!view || busy || !saves}>
          {t.common.save}
        </button>
      </div>
      {note && <p className={note.error ? 'error-line' : 'muted small'}>{note.text}</p>}
    </section>
  );
}
