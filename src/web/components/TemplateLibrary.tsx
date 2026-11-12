import { useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { ProviderModels, ProviderStatus, TeamPreset } from '../../shared/types';
import { api } from '../api';
import { useI18n } from '../i18n';
import { Deferred, lazyPart } from './Deferred';
import { MemberDots } from './MemberDots';
import { FlowDraftNotice } from './Flow';
import { templateDrafts, type TemplateFlowDraft } from '../flows';
import { Loading } from './Loading';

const TemplateEditor = lazyPart(() => import('./TemplateEditor').then((m) => m.TemplateEditor));

const TemplateImport = lazyPart(() => import('./TemplateImport').then((m) => m.TemplateImport));

interface Props {
  providers: ProviderStatus[];
  catalog: ProviderModels[];
  importTemplate?: string;
  onImportClosed?: () => void;
}

type Editing = { key: string; preset?: TeamPreset; resume?: TemplateFlowDraft };

/** The same saved teams are available when starting a chat or an automation. */
export function TemplateLibrary({ providers, catalog, importTemplate, onImportClosed }: Props) {
  const { t, lang } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [presets, setPresets] = useState<TeamPreset[]>();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [loadTemplate, setLoadTemplate] = useState(false);
  const [error, setError] = useState('');
  /** A template's editor closed with changes: kept, and offered here until it is saved or discarded. */
  const kept = useSyncExternalStore(templateDrafts.subscribe, templateDrafts.get);

  useEffect(() => {
    if (importTemplate) setExpanded(true);
  }, [importTemplate]);

  const closeImport = () => {
    setLoadTemplate(false);
    if (importTemplate) onImportClosed?.();
  };

  // The built-in names and descriptions follow the current language.
  useEffect(() => {
    if (!expanded) return;
    let active = true;
    setError('');
    setPresets(undefined);
    api
      .listPresets()
      .then((list) => {
        if (active) setPresets(list);
      })
      .catch((e) => {
        if (active) setError(String(e.message ?? e));
      });
    return () => {
      active = false;
    };
  }, [expanded, lang]);

  /** Opens a template, or a new one: the draft kept for it continues; another one's is discarded first, if the user agrees. */
  const open = (preset?: TeamPreset) => {
    const key = preset ? preset.id : 'new';
    if (kept && kept.key !== key) {
      if (!confirm(t.flow.confirmDiscard)) return;
      templateDrafts.set(undefined);
    }
    setEditing({ key: preset ? preset.id : `new-${Date.now()}`, preset, resume: kept?.key === key ? kept : undefined });
  };
  const resume = (draft: TemplateFlowDraft) => setEditing({ key: `${draft.key}-${Date.now()}`, preset: draft.preset, resume: draft });
  const discard = () => {
    if (confirm(t.flow.confirmDiscard)) templateDrafts.set(undefined);
  };

  const saved = (p: TeamPreset) => {
    setPresets((ps) => (ps?.some((x) => x.id === p.id) ? ps.map((x) => (x.id === p.id ? p : x)) : [...(ps ?? []), p]));
    setEditing(null);
  };

  const deletePreset = async (p: TeamPreset) => {
    if (!confirm(p.published ? t.newChat.confirmDeletePublished(p.name) : t.newChat.confirmDeleteTemplate(p.name))) return;
    try {
      await api.deletePreset(p.id);
      setPresets((ps) => ps?.filter((x) => x.id !== p.id));
      if (templateDrafts.get()?.key === p.id) templateDrafts.set(undefined);
      if (editing?.preset?.id === p.id) setEditing(null);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <>
      <details className="template-library" open={expanded} onToggle={(e) => setExpanded(e.currentTarget.open)}>
        <summary>
          {t.newChat.templates}
          {kept && <span className="muted small template-draft-note"> · {t.flow.draftKept}</span>}
        </summary>
        <p className="muted small">{t.newChat.templatesHint}</p>
        {kept && (
          <FlowDraftNotice
            what={kept.name.trim() || (kept.preset ? kept.preset.name : t.template.newTitle)}
            stoppedAt={t.flow.stoppedAt(
              kept.step + 1,
              [t.template.flow.whatTitle, t.template.flow.whoTitle, t.template.flow.confirmTitle][kept.step]!,
            )}
            onResume={() => resume(kept)}
            onDiscard={discard}
          />
        )}
        {error && (
          <p className="error-line" role="alert">
            {error}
          </p>
        )}
        {presets ? (
          <div className="preset-row">
            {presets.map((p) => (
              <div key={p.id} className="preset-card">
                {/* Every card the same size: a long name or description ends in "…" (in full on hover). */}
                <button className="preset-main" onClick={() => open(p)} aria-haspopup="dialog">
                  <span className="preset-top">
                    <MemberDots agents={p.agents} className="preset-dots" max={6} />
                    {p.builtin ? (
                      <span className="preset-tag">{t.newChat.builtin}</span>
                    ) : (
                      p.source && (
                        <span className="preset-tag preset-tag-source">
                          {p.source.author ? t.newChat.importedFrom(p.source.author) : t.newChat.imported}
                        </span>
                      )
                    )}
                  </span>
                  <strong className="preset-name" title={p.name}>
                    {p.name}
                  </strong>
                  {p.description && (
                    <span className="muted small preset-desc" title={p.description}>
                      {p.description}
                    </span>
                  )}
                </button>
                {!p.builtin && (
                  <button className="icon-button preset-delete" aria-label={t.newChat.deleteTemplate} onClick={() => deletePreset(p)}>
                    ×
                  </button>
                )}
              </div>
            ))}
            <div className="preset-card new-template">
              <button className="preset-main" onClick={() => open()} aria-haspopup="dialog">
                <strong className="preset-name">＋ {t.newChat.newTemplate}</strong>
                <span className="muted small preset-desc">{t.newChat.newTemplateDescription}</span>
              </button>
            </div>
            <div className="preset-card load-template">
              <button className="preset-main" onClick={() => setLoadTemplate(true)} aria-haspopup="dialog">
                <strong className="preset-name">↓ {t.newChat.loadTemplate}</strong>
                <span className="muted small preset-desc">{t.newChat.loadTemplateDescription}</span>
              </button>
            </div>
          </div>
        ) : (
          !error && <Loading />
        )}
      </details>
      {editing &&
        createPortal(
          <Deferred onClose={() => setEditing(null)}>
            <TemplateEditor
              key={editing.key}
              preset={editing.preset}
              resume={editing.resume}
              providers={providers}
              catalog={catalog}
              onSaved={saved}
              onPublished={(published) => {
                setPresets((ps) => ps?.map((p) => (p.id === editing.preset?.id ? { ...p, published } : p)));
              }}
              onClose={() => setEditing(null)}
            />
          </Deferred>,
          document.body,
        )}
      {(loadTemplate || importTemplate) &&
        createPortal(
          <Deferred onClose={closeImport}>
            <TemplateImport
              key={importTemplate}
              initialId={importTemplate}
              onImported={(p) => {
                saved(p);
                closeImport();
              }}
              onClose={closeImport}
            />
          </Deferred>,
          document.body,
        )}
    </>
  );
}
