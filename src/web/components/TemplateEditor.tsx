import { useEffect, useId, useRef, useState } from 'react';
import type { ProviderModels, ProviderStatus, TeamPreset } from '../../shared/types';
import { api } from '../api';
import { useT } from '../i18n';
import { useLimits } from '../limits';
import { revisionOutcome, sameTeam } from '../chat';
import { teamChangeText } from '../copy';
import { LAST_STEP, applyTeamExample, teamSentence, templateDrafts, type FlowStep, type TemplateFlowDraft } from '../flows';
import { blankAgents, fitTemplateAgents, templateKey, templateTextChanges } from '../templates';
import { FlowBack, FlowFill, FlowHead, FlowMore, FlowNext, FlowPills, FlowSummary } from './Flow';
import { LeadAsk } from './LeadAsk';
import { TeamEditor, teamProblems, type Team } from './TeamEditor';
import { TemplateShare } from './TemplateShare';
import { useDialog } from './useDialog';
import { DialogClose } from './DialogShell';

/** A template's team as the editor holds it (a template has no working directory). */
function teamOf(p: TeamPreset): Team {
  return {
    // Fresh ids so edits never leak back into the preset object.
    agents: p.agents.map((a) => ({ ...a, id: crypto.randomUUID() })),
    settings: { ...p.settings, cwd: '' },
  };
}

/**
 * The team the editor opens with: a new template's members on the CLIs ready here, a template's
 * own moved off the CLIs that cannot run here (`moved`, their names). Only once the CLIs' statuses
 * have come (`known`); before that, a new template has no members and a template stays as it is.
 */
function opening(preset: TeamPreset | undefined, providers: ProviderStatus[]): { team: Team; moved: string[]; known: boolean } {
  const known = providers.length > 0;
  if (!preset) {
    return {
      team: { agents: blankAgents(providers), settings: { mode: 'roundtable', rounds: 1, maxHops: 8, permission: 'read-only', cwd: '' } },
      moved: [],
      known,
    };
  }
  const team = teamOf(preset);
  const fit = fitTemplateAgents(team.agents, providers);
  return { team: { ...team, agents: fit.agents }, moved: fit.moved, known };
}

interface Props {
  /** The template to edit (a built-in one is saved as a copy of the user's); none: a new template. */
  preset?: TeamPreset;
  /** The draft this editor was left with, to continue (`templateDrafts`). */
  resume?: TemplateFlowDraft;
  providers: ProviderStatus[];
  catalog: ProviderModels[];
  onSaved: (p: TeamPreset) => void;
  /** The template was published to the gallery from its share dialog, or taken down. */
  onPublished?: (published: TeamPreset['published']) => void;
  onClose: () => void;
}

/**
 * A template the lead agent may choose for a question, in a dialog, in three steps: what the team does
 * together (its description), who goes first (its members as rows, how they take turns under More
 * settings), and the summary to confirm with its name (its team checks under More settings). A template
 * that exists opens at the summary, each step a click away, and can be saved from any step. Closed with
 * changes, it is kept as a draft the template library offers again. The user designs teams here; the
 * lead picks, adapts or replaces them per question.
 */
export function TemplateEditor({ preset, resume, providers, catalog, onSaved, onPublished, onClose }: Props) {
  const t = useT();
  const f = t.template.flow;
  const { maxTeamAgents } = useLimits();
  const builtin = Boolean(preset?.builtin);
  const draftKey = preset?.id ?? 'new';
  const [name, setName] = useState(() => resume?.name ?? (preset ? (builtin ? t.template.copyName(preset.name) : preset.name) : ''));
  const [description, setDescription] = useState(resume?.description ?? preset?.description ?? '');
  const [start] = useState(() => opening(preset, providers));
  const [team, setTeam] = useState<Team>(resume?.team ?? start.team);
  const [moved, setMoved] = useState(resume?.moved ?? start.moved);
  // What the editor opened with: a template that exists is saved (or copied) only once something
  // changed, or its members moved off CLIs that cannot run here, and closing keeps the changes the user
  // made as a draft.
  const keyOf = (agents: Team['agents'], settings: Team['settings']) => templateKey({ name, description, agents, settings });
  const [opened, setOpened] = useState(() => resume?.opened ?? keyOf(start.team.agents, start.team.settings));
  const changed = keyOf(team.agents, team.settings) !== opened;
  const unchanged = Boolean(preset) && !changed && moved.length === 0;
  /** One that exists opens at its summary, and can be saved from any step. */
  const existing = Boolean(preset);
  const [step, setStep] = useState<FlowStep>(resume?.step ?? (existing ? LAST_STEP : 0));
  const [assist, setAssist] = useState(false);
  const whatId = useId();
  const whatHint = useId();
  const nameId = useId();
  // Opened before the CLIs' statuses came (the page had just loaded): once they do, and while the
  // user has changed nothing, the members are set as they would have been.
  const [saving, setSaving] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const known = useRef(resume ? true : start.known);
  /** The example last picked: picked before the statuses came, its roles had no members to go to yet. */
  const picked = useRef<{ text: string; roles: readonly string[] } | undefined>(undefined);
  // Once, when the statuses first come: the team opened as they say. Not while the lead agent writes it
  // (asked before they came, as on a slow start): its answer is about the team as it was, and would be
  // dropped as stale; once it is done, its team stands, or, when it changed nothing, the statuses' does.
  useEffect(() => {
    if (known.current || !providers.length || drafting) return;
    known.current = true;
    const next = opening(preset, providers);
    if (changed) {
      // A new template changed before its members came (an example picked, a setting): they come now, with
      // the roles of the example still described. Members the user added meanwhile stand.
      if (preset || team.agents.length) return;
      const example = picked.current?.text === description ? picked.current : undefined;
      setTeam({ ...team, agents: example ? applyTeamExample(next.team.agents, example.roles) : next.team.agents });
      setOpened(templateKey({ name: '', description: '', agents: next.team.agents, settings: next.team.settings }));
      return;
    }
    setTeam(next.team);
    setMoved(next.moved);
    setOpened(keyOf(next.team.agents, next.team.settings));
  }, [providers, drafting]);
  /** The lead agent writes the template's team checks (in the editor below): Save waits for it too. */
  const [checksDrafting, setChecksDrafting] = useState(false);
  const [error, setError] = useState('');
  /** The template now, for the lead agent's answer: the user may change it while it works. */
  const latest = useRef({ name, description, team });
  latest.current = { name, description, team };
  // The share dialog, over this one: only for a template of the user's, as it is saved.
  const [sharing, setSharing] = useState(false);
  const source = preset?.source;
  const teamIssues = teamProblems(team, t, { members: true, template: true, maxAgents: maxTeamAgents });
  const problems = [...(name.trim() ? [] : [t.template.needName]), ...teamIssues];
  // The description is optional: the first step always goes on; the members must be right to leave the second.
  const stepProblems = step === 0 ? [] : step === 1 ? teamIssues : problems;
  const title = !preset ? t.template.newTitle : builtin ? t.template.builtinTitle(preset.name) : t.template.editTitle(preset.name);
  // Closed with changes, the template is kept as a draft the library offers again; without, a draft it was is gone.
  const settledRef = useRef(false);
  const draftState = useRef({ changed, draftKey, preset, name, description, team, moved, step, opened });
  draftState.current = { changed, draftKey, preset, name, description, team, moved, step, opened };
  const persistDraft = () => {
    const s = draftState.current;
    if (s.changed) {
      templateDrafts.set({
        key: s.draftKey,
        preset: s.preset,
        name: s.name,
        description: s.description,
        team: s.team,
        moved: s.moved,
        step: s.step,
        opened: s.opened,
      });
    } else if (templateDrafts.get()?.key === s.draftKey) {
      templateDrafts.set(undefined);
    }
  };
  useEffect(
    () => () => {
      if (!settledRef.current && draftState.current.changed) persistDraft();
    },
    [],
  );
  const close = () => {
    settledRef.current = true;
    persistDraft();
    onClose();
  };
  const dialog = useRef<HTMLDivElement>(null);
  useDialog(dialog, close);

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      const { cwd: _cwd, ...settings } = team.settings;
      const saved = await api.savePreset({
        // A saved template is updated in place; a built-in one becomes a new template of the user's.
        ...(preset && !builtin ? { id: preset.id } : {}),
        name: name.trim(),
        description: description.trim() || undefined,
        agents: team.agents,
        settings,
      });
      settledRef.current = true;
      if (templateDrafts.get()?.key === draftKey) templateDrafts.set(undefined);
      onSaved(saved);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const drafter = (
    <LeadAsk
      title={t.templateDraft.title}
      hint={t.templateDraft.hint}
      placeholder={t.templateDraft.placeholder}
      submit={t.templateDraft.submit}
      working={t.templateDraft.working}
      review={t.templateDraft.review}
      unchanged={t.templateDraft.unchanged}
      changedMeanwhile={t.templateDraft.changedMeanwhile}
      onBusy={setDrafting}
      onClose={() => setAssist(false)}
      ask={async (request, signal) => {
        const sent = latest.current;
        const { mode, rounds, maxHops } = sent.team.settings;
        const r = await api.draftTemplate(
          { request, name: sent.name, description: sent.description, agents: sent.team.agents, settings: { mode, rounds, maxHops } },
          signal,
        );
        const now = latest.current;
        if (now.name !== sent.name || now.description !== sent.description) return 'stale';
        const outcome = revisionOutcome({ sent: sent.team, now: now.team, blocked: false, revision: r });
        if (outcome.kind === 'stale') return 'stale';
        const afterTeam = outcome.kind === 'changed' ? outcome.team : sent.team;
        // A new template's members are only a starting point (one on each CLI, no role): dropping them is not news.
        const fresh = sent.team.agents.every((a) => !a.role.trim());
        const changes = [
          ...(outcome.kind === 'changed'
            ? outcome.changes.filter((c) => !(fresh && c.kind === 'removed')).map((c) => teamChangeText(c, t))
            : []),
          ...templateTextChanges(sent, r, t),
        ];
        if (!changes.length) return { reason: r.reason, changes: [], meta: r.meta };
        setTeam(afterTeam);
        setName(r.name);
        setDescription(r.description);
        return {
          reason: r.reason,
          changes,
          meta: r.meta,
          undo: () => {
            setTeam(sent.team);
            setName(sent.name);
            setDescription(sent.description);
          },
          // Only while the template is still as the lead agent left it: later edits are not thrown away.
          undoable: () =>
            sameTeam(latest.current.team, afterTeam) && latest.current.name === r.name && latest.current.description === r.description,
        };
      }}
    />
  );

  // 1. What the team does together: the template's description, with examples that also give the members roles.
  const what = (
    <div className="field">
      <label className="visually-hidden" htmlFor={whatId}>
        {t.template.description}
      </label>
      <textarea
        id={whatId}
        aria-describedby={whatHint}
        value={description}
        rows={3}
        maxLength={2000}
        placeholder={f.whatPlaceholder}
        onChange={(e) => setDescription(e.target.value)}
      />
      <span className="small muted" id={whatHint}>
        {f.whatHint}
      </span>
      {!description.trim() && (
        <FlowPills
          label={f.examplesLabel}
          items={f.examples.map((example) => ({
            key: example.label,
            label: example.label,
            onClick: () => {
              picked.current = example;
              setDescription(example.text);
              setTeam((now) => ({ ...now, agents: applyTeamExample(now.agents, example.roles) }));
              requestAnimationFrame(() => document.getElementById(whatId)?.focus());
            },
          }))}
        />
      )}
    </div>
  );

  // 2. Who goes first: the members as rows, how they take turns under More settings.
  const who = <TeamEditor value={team} onChange={setTeam} providers={providers} catalog={catalog} members template layout="rows" />;

  // 3. The summary to confirm, the template's name, and its team checks under More settings.
  const confirm = (
    <>
      <FlowSummary
        rows={[
          { label: f.what, value: description.trim() || '—', onChange: () => setStep(0) },
          { label: f.who, value: teamSentence(team.agents, team.settings.mode, t), onChange: () => setStep(1) },
        ]}
      />
      <div className="field">
        <label htmlFor={nameId}>{t.template.name}</label>
        <input
          id={nameId}
          value={name}
          maxLength={100}
          placeholder={t.template.namePlaceholder}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <FlowMore open={Boolean(team.settings.checks)}>
        <TeamEditor
          value={team}
          onChange={setTeam}
          providers={providers}
          catalog={catalog}
          members
          template
          only="checks"
          onDrafting={setChecksDrafting}
        />
      </FlowMore>
    </>
  );

  const titles = [f.whatTitle, f.whoTitle, f.confirmTitle];
  const last = step === LAST_STEP;
  const saveLabel = saving ? t.template.saving : builtin ? t.template.saveCopy : preset ? t.template.save : t.flow.create;
  return (
    <div className="modal-scrim" onClick={close}>
      <div
        ref={dialog}
        className="modal template-editor"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="drawer-head">
          <h2>{title}</h2>
          <DialogClose onClick={close} />
        </header>
        <div className="template-editor-body">
          {builtin && <p className="muted small">{t.template.builtinNote}</p>}
          {source && (
            <p className="muted small">
              {source.kind === 'file'
                ? t.template.fromFile
                : source.author
                  ? t.template.fromGallery(source.author)
                  : t.template.fromGalleryNoAuthor}
              {source.url && (
                <>
                  {' '}
                  <a href={source.url} target="_blank" rel="noreferrer">
                    {t.template.viewOriginal}
                  </a>
                </>
              )}
            </p>
          )}
          {moved.length > 0 && <p className="muted small template-moved">{t.template.moved(moved.join(t.common.listSeparator))}</p>}
          <section className="flow-step">
            <FlowHead
              step={step}
              title={titles[step]!}
              level={3}
              action={<FlowFill open={assist} disabled={saving} onClick={() => setAssist(!assist)} />}
            />
            {assist && drafter}
            {/* While the lead agent writes the template, it holds still. */}
            <fieldset className="team-fieldset template-fieldset" disabled={drafting}>
              {step === 0 ? what : step === 1 ? who : confirm}
            </fieldset>
          </section>
        </div>
        <footer className="template-editor-foot">
          {step > 0 && <FlowBack disabled={saving} onClick={() => setStep((step - 1) as FlowStep)} />}
          {error || stepProblems[0] ? (
            <span className="error-line">{error || stepProblems[0]}</span>
          ) : (
            unchanged && <span className="muted small">{builtin ? t.template.unchangedBuiltin : t.template.unchanged}</span>
          )}
          {preset && !builtin && (
            <button
              type="button"
              className="ghost"
              disabled={changed || saving || drafting || checksDrafting}
              title={changed ? t.template.shareSaveFirst : undefined}
              aria-haspopup="dialog"
              onClick={() => setSharing(true)}
            >
              {t.template.share}
            </button>
          )}
          {!last && <FlowNext secondary={existing} disabled={stepProblems.length > 0} onClick={() => setStep((step + 1) as FlowStep)} />}
          {(existing || last) && (
            <button
              type="button"
              className="primary"
              disabled={saving || drafting || checksDrafting || unchanged || problems.length > 0}
              onClick={save}
            >
              {saveLabel}
            </button>
          )}
        </footer>
      </div>
      {sharing && preset && <TemplateShare preset={preset} onPublished={onPublished} onClose={() => setSharing(false)} />}
    </div>
  );
}
