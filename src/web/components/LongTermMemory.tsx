import { useEffect, useState } from 'react';
import {
  MEMORY_KINDS,
  MEMORY_LIMITS,
  type MemoryEmbeddingSettings,
  type MemoryKind,
  type MemoryNote,
  type MemorySettings,
  type MemoryState,
  type MemoryTidyPreview,
  type MemoryView,
} from '../../shared/types';
import { api } from '../api';
import { useI18n } from '../i18n';
import { authorText, firstFilter, folderOptions, memoryCounts, memoryManaged, replacedBy, shownNotes, tidyStatus } from '../memory';
import { changes, draftWith } from '../leadCard';
import { PinIcon } from './icons';
import { Loading } from './Loading';

/** How often the view is read again while the lead agent tidies the notes. */
const TIDY_POLL_MS = 3000;

/**
 * Settings → Members → Lead member → Long-term memory: its switches, the lead agent's tidying, and every note, by
 * state, to keep, change, pin, set aside, restore or delete. On by default; turned off with no notes kept, only
 * its explanation and the switch that turns it on again (`memoryManaged()`). Its switches are the lead card's
 * draft (`settingsDraft`, saved by the card's one Save, which hands back the view it saved as `saved`); its notes and
 * tidying act at once.
 */
export function LongTermMemorySection({
  settingsDraft,
  onDraft,
  saved,
}: {
  settingsDraft: Partial<MemorySettings>;
  onDraft: (draft: Partial<MemorySettings>) => void;
  saved?: MemoryView;
}) {
  const { t, lang } = useI18n();
  const m = t.longTerm;
  const [view, setView] = useState<MemoryView>();
  const [folders, setFolders] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<MemoryState>();
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState('');
  const [draftCwd, setDraftCwd] = useState('');
  const [draftKind, setDraftKind] = useState<MemoryKind | ''>('');
  const [preview, setPreview] = useState<MemoryTidyPreview>();
  const [busy, setBusy] = useState(false);

  const run = async (call: () => Promise<MemoryView>): Promise<boolean> => {
    setBusy(true);
    setError('');
    try {
      setView(await call());
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void run(() => api.memory());
    api
      .cwds()
      .then((w) => setFolders(w.dirs.map((d) => d.path)))
      .catch(() => undefined);
  }, []);

  // What the card's Save saved.
  useEffect(() => {
    if (saved) setView(saved);
  }, [saved]);

  // While the lead agent tidies, its changes show up as they are made.
  useEffect(() => {
    if (!view?.tidying) return;
    const timer = setInterval(() => {
      api
        .memory()
        .then(setView)
        .catch(() => undefined);
    }, TIDY_POLL_MS);
    return () => clearInterval(timer);
  }, [view?.tidying]);

  if (!view) return error ? <p className="error-line">{error}</p> : <Loading />;

  const counts = memoryCounts(view.notes);
  const state = filter ?? firstFilter(counts);
  const notes = shownNotes(view.notes, state, query);
  const when = (ms: number) => new Date(ms).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' });
  // As the user set them, saved or not; what acts at once (Tidy up now) follows what is saved.
  const settings = { ...view.settings, ...settingsDraft };
  const embedding: MemoryEmbeddingSettings = {
    enabled: false,
    provider: 'ollama',
    baseUrl: 'http://127.0.0.1:11434',
    model: 'nomic-embed-text',
    ...(view.settings.embedding ?? {}),
    ...(settingsDraft.embedding ?? {}),
  };
  const managed = memoryManaged({ ...view, settings });
  const setting = (patch: Partial<MemorySettings>) => onDraft(draftWith(view.settings, settingsDraft, patch));
  const setEmbedding = (patch: Partial<MemoryEmbeddingSettings>) => setting({ embedding: { ...embedding, ...patch } });
  // Tidy up now acts on what is saved: not while a switch here waits for the card's Save.
  const unsaved = changes(settingsDraft);
  const options = folderOptions(view.notes, folders);

  return (
    <div className="long-term-memory">
      <p className="muted small">{m.hint}</p>
      {view.purgedSinceView ? <p className="warn-line small">{m.purgedNotice(view.purgedSinceView)}</p> : null}
      <label className="check-row">
        <input type="checkbox" checked={settings.enabled} disabled={busy} onChange={(e) => setting({ enabled: e.target.checked })} />
        <span>{m.enabled}</span>
      </label>
      {managed && (
        <>
          <fieldset className="memory-options" disabled={!settings.enabled || busy}>
            <label className="check-row">
              <input type="checkbox" checked={settings.review} onChange={(e) => setting({ review: e.target.checked })} />
              <span>{m.review}</span>
            </label>
            <p className="muted small">{m.reviewHint}</p>
            <label className="check-row">
              <input type="checkbox" checked={settings.autoTidy} onChange={(e) => setting({ autoTidy: e.target.checked })} />
              <span>{m.autoTidy}</span>
            </label>
            <p className="muted small">{m.autoTidyHint(MEMORY_LIMITS.tidyAfterChanges, MEMORY_LIMITS.tidyHours)}</p>

            <div className="button-row memory-tidy">
              <span className="muted small" role="status">
                {unsaved ? t.settings.saveFirst : tidyStatus(t, view, when)}
              </span>
              <button
                type="button"
                className="ghost small-button"
                disabled={view.tidying || !counts.active || !view.settings.enabled || unsaved}
                onClick={() => void run(() => api.tidyMemory())}
              >
                {m.tidyNow}
              </button>
            </div>

            <details className="memory-advanced">
              <summary className="memory-advanced-summary">
                <span className="small">{m.advancedTitle}</span>
                <span className="memory-index-badge small">
                  {m.advancedBadge(settings.archiveRetentionDays ?? MEMORY_LIMITS.archiveRetentionDays, view.index, embedding.enabled)}
                </span>
              </summary>
              <div className="memory-advanced-body">
                {view.index && (
                  <div className="memory-head-meta">
                    <span className="memory-index-badge small">{m.indexBadge(view.index)}</span>
                  </div>
                )}
                <div className="memory-tuning-grid">
                  <label className="memory-tuning-field">
                    <span className="small">{m.archiveRetention}</span>
                    <input
                      type="number"
                      min={0}
                      max={365}
                      value={settings.archiveRetentionDays ?? MEMORY_LIMITS.archiveRetentionDays}
                      onChange={(e) => {
                        const n = Math.max(0, Math.min(365, Math.floor(Number(e.target.value) || 0)));
                        setting({ archiveRetentionDays: n });
                      }}
                    />
                    <span className="muted small">{m.archiveRetentionHint}</span>
                  </label>
                </div>

                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={Boolean(settings.legacyRanking)}
                    onChange={(e) => setting({ legacyRanking: e.target.checked })}
                  />
                  <span>{m.legacyRanking}</span>
                </label>
                <p className="muted small">{m.legacyRankingHint}</p>

                <div className="memory-embedding-box">
                  <label className="check-row">
                    <input type="checkbox" checked={embedding.enabled} onChange={(e) => setEmbedding({ enabled: e.target.checked })} />
                    <span>{m.embeddingEnabled}</span>
                  </label>
                  <p className="muted small">{m.embeddingHint}</p>
                  {embedding.enabled && (
                    <div className="memory-embedding-fields">
                      <label className="memory-tuning-field">
                        <span className="small">{m.embeddingProvider}</span>
                        <select
                          value={embedding.provider}
                          onChange={(e) => setEmbedding({ provider: e.target.value as MemoryEmbeddingSettings['provider'] })}
                        >
                          <option value="ollama">Ollama (local)</option>
                          <option value="openai-local">OpenAI-compatible (local)</option>
                        </select>
                      </label>
                      <label className="memory-tuning-field">
                        <span className="small">{m.embeddingUrl}</span>
                        <input
                          type="url"
                          value={embedding.baseUrl}
                          placeholder="http://127.0.0.1:11434"
                          onChange={(e) => setEmbedding({ baseUrl: e.target.value })}
                        />
                      </label>
                      <label className="memory-tuning-field">
                        <span className="small">{m.embeddingModel}</span>
                        <input
                          type="text"
                          value={embedding.model}
                          placeholder="nomic-embed-text"
                          onChange={(e) => setEmbedding({ model: e.target.value })}
                        />
                      </label>
                    </div>
                  )}
                </div>

                <div className="button-row memory-advanced-actions">
                  <button
                    type="button"
                    className="ghost small-button"
                    disabled={view.tidying || !counts.active || !view.settings.enabled || unsaved}
                    onClick={async () => {
                      setBusy(true);
                      setError('');
                      try {
                        const res = await api.previewTidyMemory();
                        setPreview(res.preview);
                        setView(res.view);
                      } catch (e) {
                        setError((e as Error).message);
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    {m.previewTidy}
                  </button>
                </div>
                {preview && (
                  <div className="memory-preview-box">
                    <p className="small">
                      <strong>{m.tidyPreviewTitle}</strong>: {preview.summary}
                    </p>
                    {preview.changes.length > 0 && (
                      <ul className="memory-preview-list small">
                        {preview.changes.slice(0, 10).map((ch, idx) => (
                          <li key={idx}>
                            [{ch.tier}] {ch.op} {ch.id ?? ch.ids?.join(', ')} {ch.reason ? `— ${ch.reason}` : ''}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
                {view.tidyRuns && view.tidyRuns.length > 0 && (
                  <details className="memory-audit-details">
                    <summary className="small muted">{m.tidyRunsTitle(view.tidyRuns.length)}</summary>
                    <ul className="memory-audit-list small muted">
                      {view.tidyRuns.slice(0, 8).map((r) => (
                        <li key={r.id}>
                          {m.tidyRunLine(when(r.startedAt), r.scanned, r.ruleDeduped, r.nearDeduped, r.applied, r.dryRun)}
                          {r.error ? ` · ${r.error}` : ''}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            </details>
          </fieldset>

          <div className="memory-add">
            <textarea
              className="memory-note-input"
              rows={2}
              value={draft}
              maxLength={MEMORY_LIMITS.noteChars}
              aria-label={m.add}
              placeholder={m.addPlaceholder}
              onChange={(e) => setDraft(e.target.value)}
            />
            <div className="button-row">
              <label className="memory-scope">
                <span className="small">{m.scope}</span>
                <select value={draftCwd} onChange={(e) => setDraftCwd(e.target.value)}>
                  <option value="">{m.everywhere}</option>
                  {options.map((f) => (
                    <option key={f} value={f} title={f}>
                      {m.folder(f)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="memory-scope">
                <span className="small">{m.kindLabel}</span>
                <select value={draftKind} onChange={(e) => setDraftKind(e.target.value as MemoryKind | '')}>
                  <option value="">{m.kindNone}</option>
                  {MEMORY_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {m.kinds[k]}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="primary"
                disabled={busy || !draft.trim()}
                onClick={async () => {
                  if (
                    await run(() =>
                      api.addMemoryNote({
                        text: draft,
                        ...(draftCwd ? { cwd: draftCwd } : {}),
                        ...(draftKind ? { kind: draftKind } : {}),
                      }),
                    )
                  ) {
                    setDraft('');
                    setDraftKind('');
                    setFilter('active');
                  }
                }}
              >
                {m.add}
              </button>
            </div>
          </div>

          <div className="memory-list-head">
            <div className="segmented" role="tablist" aria-label={m.title}>
              {(['active', 'pending', 'archived'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  role="tab"
                  aria-selected={state === s}
                  className={state === s ? 'on' : ''}
                  onClick={() => setFilter(s)}
                >
                  {m.filters[s](counts[s])}
                </button>
              ))}
            </div>
            <input
              type="search"
              className="memory-search"
              value={query}
              placeholder={m.search}
              aria-label={m.search}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </>
      )}
      {error && <p className="error-line">{error}</p>}
      {managed &&
        (notes.length ? (
          <ul className="memory-list">
            {notes.map((n) => (
              <NoteRow key={n.id} note={n} view={view} options={options} when={when} busy={busy} run={run} />
            ))}
          </ul>
        ) : (
          <p className="muted small">{query.trim() ? m.noMatch : m.empty[state]}</p>
        ))}
    </div>
  );
}

function NoteRow({
  note: n,
  view,
  options,
  when,
  busy,
  run,
}: {
  note: MemoryNote;
  view: MemoryView;
  options: string[];
  when: (ms: number) => string;
  busy: boolean;
  run: (call: () => Promise<MemoryView>) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const m = t.longTerm;
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(n.text);
  const [cwd, setCwd] = useState(n.cwd ?? '');
  const source = n.conversationId ? view.sources[n.conversationId] : undefined;
  const after = n.state === 'archived' ? replacedBy(view.notes, n.id) : undefined;
  const folders = n.cwd && !options.includes(n.cwd) ? [n.cwd, ...options] : options;

  return (
    <li className={`memory-row memory-${n.state}`}>
      {editing ? (
        <div className="memory-edit">
          <textarea
            className="memory-note-input"
            rows={3}
            value={text}
            maxLength={MEMORY_LIMITS.noteChars}
            aria-label={m.edit}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="button-row">
            <label className="memory-scope">
              <span className="small">{m.scope}</span>
              <select value={cwd} onChange={(e) => setCwd(e.target.value)}>
                <option value="">{m.everywhere}</option>
                {folders.map((f) => (
                  <option key={f} value={f} title={f}>
                    {m.folder(f)}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="ghost" onClick={() => setEditing(false)}>
              {t.common.cancel}
            </button>
            <button
              type="button"
              className="primary"
              disabled={busy || !text.trim()}
              onClick={async () => {
                const patch = { ...(text !== n.text ? { text } : {}), ...(cwd !== (n.cwd ?? '') ? { cwd: cwd || null } : {}) };
                if (await run(() => api.editMemoryNote(n.id, patch))) setEditing(false);
              }}
            >
              {t.common.save}
            </button>
          </div>
        </div>
      ) : (
        <p className="memory-row-text">
          {n.pinned && (
            <span
              className="memory-pin"
              title={n.pinned === 'user' ? m.pinned : m.pinnedByLead}
              aria-label={n.pinned === 'user' ? m.pinned : m.pinnedByLead}
            >
              <PinIcon size={14} upright />
            </span>
          )}
          {n.text}
        </p>
      )}
      <p className="memory-meta muted small">
        <span title={n.cwd}>{n.cwd ? m.folder(n.cwd) : n.groupId ? m.groupScope(n.groupId) : m.everywhere}</span>
        {n.kind && <span className="memory-kind-tag">{m.kinds[n.kind]}</span>}
        {n.expiresAt && <span>{m.expiresOn(new Date(n.expiresAt).toISOString().slice(0, 10))}</span>}
        <span>{m.basis[n.basis]}</span>
        <span>{m.by(authorText(t, n))}</span>
        <span>{when(n.updatedAt)}</span>
        {source !== undefined && <span>{m.from(source)}</span>}
        {n.replaces?.length ? <span>{m.replaces(n.replaces.length)}</span> : null}
        {after && <span>{m.replacedBy(after)}</span>}
        {n.reason && <span>{m.reason(n.reason)}</span>}
        <code className="memory-id">{n.id}</code>
      </p>
      {n.proposal && n.state === 'active' && (
        <div className="memory-proposal-banner">
          <span className="small">
            {m.proposalBanner(n.proposal.op)}
            {n.proposal.reason ? ` — ${n.proposal.reason}` : ''}
          </span>
          <div className="button-row">
            <button
              type="button"
              className="primary small-button"
              disabled={busy}
              onClick={() => void run(() => api.editMemoryNote(n.id, { proposal: 'accept' }))}
            >
              {m.proposalAccept}
            </button>
            <button
              type="button"
              className="ghost small-button"
              disabled={busy}
              onClick={() => void run(() => api.editMemoryNote(n.id, { proposal: 'reject' }))}
            >
              {m.proposalReject}
            </button>
          </div>
        </div>
      )}
      {!editing && (
        <div className="memory-row-actions">
          {n.state === 'pending' && (
            <>
              <button
                type="button"
                className="primary small-button"
                disabled={busy}
                onClick={() => void run(() => api.editMemoryNote(n.id, { state: 'active' }))}
              >
                {m.keep}
              </button>
              <button
                type="button"
                className="ghost small-button"
                disabled={busy}
                onClick={() => void run(() => api.deleteMemoryNote(n.id))}
              >
                {m.discard}
              </button>
            </>
          )}
          {n.state === 'active' && (
            <button
              type="button"
              className="ghost small-button"
              disabled={busy}
              onClick={() => void run(() => api.editMemoryNote(n.id, { pinned: !n.pinned }))}
            >
              {n.pinned ? m.unpin : m.pin}
            </button>
          )}
          {n.state !== 'archived' && (
            <button
              type="button"
              className="ghost small-button"
              disabled={busy}
              onClick={() => {
                setText(n.text);
                setCwd(n.cwd ?? '');
                setEditing(true);
              }}
            >
              {m.edit}
            </button>
          )}
          {n.state === 'active' && (
            <button
              type="button"
              className="ghost small-button"
              disabled={busy}
              onClick={() => void run(() => api.editMemoryNote(n.id, { state: 'archived' }))}
            >
              {m.archive}
            </button>
          )}
          {n.state === 'archived' && (
            <>
              <button
                type="button"
                className="ghost small-button"
                disabled={busy}
                onClick={() => void run(() => api.editMemoryNote(n.id, { state: 'active' }))}
              >
                {m.restore}
              </button>
              <button
                type="button"
                className="ghost small-button danger-text"
                disabled={busy}
                onClick={() => {
                  if (confirm(m.deleteConfirm)) void run(() => api.deleteMemoryNote(n.id));
                }}
              >
                {m.delete}
              </button>
            </>
          )}
        </div>
      )}
    </li>
  );
}
