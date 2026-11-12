import { PROVIDER_LABEL, type SharedTemplate } from '../../shared/types';
import { useI18n } from '../i18n';
import { PROVIDER_COLOR } from '../util';

/** The day a gallery template was published, in the UI language; nothing for a date that is not one. */
function day(iso: string | undefined, lang: string): string | undefined {
  const at = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(at) ? undefined : new Date(at).toLocaleDateString(lang, { year: 'numeric', month: 'short', day: 'numeric' });
}

/**
 * A shared template, read-only, as the dialogs that load and share one show it: what it is for, how its
 * members take turns, and each member's position in full (it becomes that agent's instructions).
 */
export function SharedTemplateView({ template }: { template: SharedTemplate }) {
  const { t, lang } = useI18n();
  const v = t.templateView;
  const s = template.settings;
  const published = day(template.publishedAt, lang);
  const meta = [
    template.author ? v.by(template.author) : undefined,
    published ? v.publishedOn(published) : undefined,
    t.modes[s.mode].label,
    s.mode === 'relay' ? v.maxHops(s.maxHops) : v.rounds(s.rounds),
    v.members(template.agents.length),
    template.lang ? v.langs[template.lang] : undefined,
  ].filter((m): m is string => Boolean(m));
  return (
    <article className="template-view">
      <header className="template-view-head">
        <h3>{template.name}</h3>
        {template.description && <p className="muted">{template.description}</p>}
        <p className="muted small template-view-meta">
          {meta.map((m) => (
            <span key={m}>{m}</span>
          ))}
        </p>
      </header>
      <ol className="template-view-members">
        {template.agents.map((a) => (
          <li key={a.name} className="template-view-member">
            <div className="template-view-who">
              <i className="template-view-dot" style={{ background: PROVIDER_COLOR[a.provider] }} aria-hidden="true" />
              <strong>@{a.name}</strong>
              <span className="muted small">{[PROVIDER_LABEL[a.provider], a.model, a.effort].filter(Boolean).join(' · ')}</span>
            </div>
            {a.role.trim() ? <p className="template-view-role">{a.role.trim()}</p> : <p className="muted small">{v.noRole}</p>}
          </li>
        ))}
      </ol>
    </article>
  );
}
