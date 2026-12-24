import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { Lang, ProviderModels, ProviderStatus, TeamPreset } from '../../shared/types';
import { api } from '../api';
import { useI18n } from '../i18n';
import { sectionId } from '../route';
import { Deferred, lazyPart } from './Deferred';
import { MemberDots } from './MemberDots';
import { FlowDraftNotice } from './Flow';
import { templateDrafts, type TemplateFlowDraft } from '../flows';
import { Loading } from './Loading';
import { SectionTitle } from './SectionTitle';

const TemplateEditor = lazyPart(() => import('./TemplateEditor').then((m) => m.TemplateEditor));

const TemplateImport = lazyPart(() => import('./TemplateImport').then((m) => m.TemplateImport));

interface Props {
  providers: ProviderStatus[];
  catalog: ProviderModels[];
  /** Loads presets when Settings → Teams is shown (and refreshes when the UI language changes). */
  active?: boolean;
  importTemplate?: string;
  onImportClosed?: () => void;
}

type Editing = { key: string; preset?: TeamPreset; resume?: TemplateFlowDraft };

/** Saved and built-in team templates, managed under Settings → Teams. */
export function TemplateLibrary({ providers, catalog, active = true, importTemplate, onImportClosed }: Props) {
  const { t, lang } = useI18n();
  const [presets, setPresets] = useState<TeamPreset[]>();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [loadTemplate, setLoadTemplate] = useState(false);
  const [error, setError] = useState('');
  const loadedLang = useRef<Lang | undefined>(undefined);
  /** A template's editor closed with changes: kept, and offered here until it is saved or discarded. */
  const kept = useSyncExternalStore(templateDrafts.subscribe, templateDrafts.get);

  const closeImport = () => {
    setLoadTemplate(false);
    if (importTemplate) onImportClosed?.();
  };

  // Close portaled dialogs if the user leaves Settings → Teams (e.g. browser Back/Forward).
  useEffect(() => {
    if (!active) {
      setEditing(null);
      setLoadTemplate(false);
    }
  }, [active]);

  // The built-in names and descriptions follow the current language. Revisiting Teams in the same
  // language refreshes quietly in place without flashing a loading state.
  useEffect(() => {
    if (!active) return;
    let live = true;
    setError('');
    if (loadedLang.current !== lang) setPresets(undefined);
    api
      .listPresets()
      .then((list) => {
        if (!live) return;
        loadedLang.current = lang;
        setPresets(list);
      })
      .catch((e) => {
        if (live) setError(String(e.message ?? e));
      });
    return () => {
      live = false;
    };
  }, [active, lang]);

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
      <section className="card template-library" id={sectionId('templates')} aria-label={t.settings.templates}>
        <SectionTitle section="templates">{t.settings.templates}</SectionTitle>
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
                <button type="button" className="preset-main" onClick={() => open(p)} aria-haspopup="dialog">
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
                  <button
                    type="button"
                    className="icon-button preset-delete"
                    aria-label={t.newChat.deleteTemplate}
                    onClick={() => deletePreset(p)}
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
            <div className="preset-card new-template">
              <button type="button" className="preset-main" onClick={() => open()} aria-haspopup="dialog">
                <strong className="preset-name">＋ {t.newChat.newTemplate}</strong>
                <span className="muted small preset-desc">{t.newChat.newTemplateDescription}</span>
              </button>
            </div>
            <div className="preset-card load-template">
              <button type="button" className="preset-main" onClick={() => setLoadTemplate(true)} aria-haspopup="dialog">
                <strong className="preset-name">↓ {t.newChat.loadTemplate}</strong>
                <span className="muted small preset-desc">{t.newChat.loadTemplateDescription}</span>
              </button>
            </div>
          </div>
        ) : (
          !error && <Loading />
        )}
      </section>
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
