import { useEffect, useId, useReducer, useRef, useState } from 'react';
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
import {
  authorText,
  firstFilter,
  folderOptions,
  groupOptions,
  hasActiveSearchFilters,
  INITIAL_MEMORY_PANEL_STATE,
  memoryCounts,
  memoryEmptyKind,
  memoryManaged,
  memoryPanelReducer,
  replacedBy,
  shownNotes,
  tidyStatus,
  type MemoryKindFilter,
  type MemoryScopeFilter,
} from '../memory';
import { autoSaveCanActOnSaved, autoSaveCanSyncExternalRefresh, autoSaveShowsRetry, autoSaveStep, type AutoSavePhase } from '../autoSave';
import {
  DEFAULT_MEMORY_EMBEDDING,
  isValidMemoryEmbeddingModel,
  isValidMemoryEmbeddingUrl,
  memorySettingsPatch,
  parseArchiveRetentionDays,
} from '../leadCard';
import { PinIcon, SearchIcon } from './icons';
import { Loading } from './Loading';

/** How often the view is read again while the lead agent tidies the notes. */
const TIDY_POLL_MS = 3000;

const retentionStringOf = (s: MemorySettings) => String(s.archiveRetentionDays ?? MEMORY_LIMITS.archiveRetentionDays);

/**
 * Settings → Members → Lead member → Long-term memory: its switches, the lead agent's tidying, an isolated
 * Add-a-note card, and a visually separated Search & browse section with state tabs, text search, and
 * scope/kind filters. On by default; turned off with no notes kept, only its explanation and the switch
 * that turns it on again (`memoryManaged()`). Every switch and option saves immediately on change.
 */
export function LongTermMemorySection({ onSaved }: { onSaved?: () => void }) {
  const { t, lang } = useI18n();
  const m = t.longTerm;
  const settingsHeadingId = useId();
  const addHeadingId = useId();
  const browseHeadingId = useId();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<MemoryView>();
  const [desired, setDesired] = useState<MemorySettings>();
  const [archiveRetentionRaw, setArchiveRetentionRaw] = useState<string>('');
  const [savePhase, setSavePhase] = useState<AutoSavePhase>('idle');
  const [saveError, setSaveError] = useState('');
  const [folders, setFolders] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<MemoryState>();
  const [panel, dispatch] = useReducer(memoryPanelReducer, INITIAL_MEMORY_PANEL_STATE);
  const [preview, setPreview] = useState<MemoryTidyPreview>();
  const [busy, setBusy] = useState(false);

  const mountedRef = useRef(true);
  const viewRef = useRef<MemoryView | undefined>(undefined);
  const desiredRef = useRef<MemorySettings | undefined>(undefined);
  const archiveRetentionRawRef = useRef<string>('');
  const phaseRef = useRef<AutoSavePhase>('idle');
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const applyServerView = (next: MemoryView) => {
    const prevConfirmed = viewRef.current?.settings;
    const hasPending = Boolean(
      prevConfirmed &&
      desiredRef.current &&
      memorySettingsPatch(prevConfirmed, desiredRef.current, { archiveRetentionRaw: archiveRetentionRawRef.current }).changed,
    );
    viewRef.current = next;
    setView(next);
    if (!desiredRef.current || autoSaveCanSyncExternalRefresh(phaseRef.current, hasPending)) {
      desiredRef.current = next.settings;
      setDesired(next.settings);
      const raw = retentionStringOf(next.settings);
      archiveRetentionRawRef.current = raw;
      setArchiveRetentionRaw(raw);
    }
  };

  const run = async (call: () => Promise<MemoryView>): Promise<boolean> => {
    setBusy(true);
    setError('');
    try {
      const next = await call();
      if (mountedRef.current) applyServerView(next);
      return true;
    } catch (e) {
      if (mountedRef.current) setError((e as Error).message);
      return false;
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const dispatchSettingsSave = (patchToSend: Partial<MemorySettings>) => {
    void api.memorySettings(patchToSend).then(
      (updated) => {
        if (!mountedRef.current) return;
        viewRef.current = updated;
        setView(updated);
        const cur = desiredRef.current ?? updated.settings;
        const evalNext = memorySettingsPatch(updated.settings, cur, { archiveRetentionRaw: archiveRetentionRawRef.current });
        const step = autoSaveStep(phaseRef.current, {
          kind: 'response-ok',
          stillChanged: evalNext.changed,
          valid: evalNext.valid,
        });
        phaseRef.current = step.phase;
        setSavePhase(step.phase);
        if (step.clearError) setSaveError('');
        if (step.syncDraftFromServer) {
          desiredRef.current = updated.settings;
          setDesired(updated.settings);
          const raw = retentionStringOf(updated.settings);
          archiveRetentionRawRef.current = raw;
          setArchiveRetentionRaw(raw);
        }
        if (step.showSaved) onSavedRef.current?.();
        if (step.dispatch) dispatchSettingsSave(evalNext.patch);
      },
      (err: Error) => {
        if (!mountedRef.current) return;
        const confirmed = viewRef.current?.settings;
        const cur = desiredRef.current;
        const evalNext =
          confirmed && cur
            ? memorySettingsPatch(confirmed, cur, { archiveRetentionRaw: archiveRetentionRawRef.current })
            : { patch: {}, valid: false, changed: false, embeddingInvalid: false, retentionInvalid: false };
        const step = autoSaveStep(phaseRef.current, {
          kind: 'response-err',
          stillChanged: evalNext.changed,
          valid: evalNext.valid,
        });
        phaseRef.current = step.phase;
        setSavePhase(step.phase);
        if (step.clearError) setSaveError('');
        if (step.showError) setSaveError(err.message);
        if (step.dispatch) dispatchSettingsSave(evalNext.patch);
      },
    );
  };

  const setting = (patch: Partial<MemorySettings>) => {
    const confirmed = viewRef.current?.settings;
    if (!confirmed) return;
    const base = desiredRef.current ?? confirmed;
    const next: MemorySettings = { ...base, ...patch };
    desiredRef.current = next;
    setDesired(next);
    const evalNext = memorySettingsPatch(confirmed, next, { archiveRetentionRaw: archiveRetentionRawRef.current });
    const step = autoSaveStep(phaseRef.current, { kind: 'edit', valid: evalNext.valid, changed: evalNext.changed });
    phaseRef.current = step.phase;
    setSavePhase(step.phase);
    if (step.clearError) setSaveError('');
    if (step.dispatch) dispatchSettingsSave(evalNext.patch);
  };

  const handleRetentionChange = (raw: string) => {
    const confirmed = viewRef.current?.settings;
    if (!confirmed) return;
    archiveRetentionRawRef.current = raw;
    setArchiveRetentionRaw(raw);
    const parsed = parseArchiveRetentionDays(raw);
    const base = desiredRef.current ?? confirmed;
    const next: MemorySettings = parsed !== undefined ? { ...base, archiveRetentionDays: parsed } : base;
    desiredRef.current = next;
    setDesired(next);
    const evalNext = memorySettingsPatch(confirmed, next, { archiveRetentionRaw: raw });
    const step = autoSaveStep(phaseRef.current, { kind: 'edit', valid: evalNext.valid, changed: evalNext.changed });
    phaseRef.current = step.phase;
    setSavePhase(step.phase);
    if (step.clearError) setSaveError('');
    if (step.dispatch) dispatchSettingsSave(evalNext.patch);
  };

  const retrySave = () => {
    const confirmed = viewRef.current?.settings;
    const cur = desiredRef.current;
    if (!confirmed || !cur) return;
    const evalNext = memorySettingsPatch(confirmed, cur, { archiveRetentionRaw: archiveRetentionRawRef.current });
    const step = autoSaveStep(phaseRef.current, { kind: 'retry', valid: evalNext.valid, changed: evalNext.changed });
    phaseRef.current = step.phase;
    setSavePhase(step.phase);
    if (step.clearError) setSaveError('');
    if (step.dispatch) dispatchSettingsSave(evalNext.patch);
  };

  useEffect(() => {
    void run(() => api.memory());
    api
      .cwds()
      .then((w) => {
        if (mountedRef.current) setFolders(w.dirs.map((d) => d.path));
      })
      .catch(() => undefined);
  }, []);

  // While the lead agent tidies, its changes show up as they are made.
  useEffect(() => {
    if (!view?.tidying) return;
    const timer = setInterval(() => {
      api
        .memory()
        .then((next) => {
          if (mountedRef.current) applyServerView(next);
        })
        .catch(() => undefined);
    }, TIDY_POLL_MS);
    return () => clearInterval(timer);
  }, [view?.tidying]);

  if (!view) return error ? <p className="error-line">{error}</p> : <Loading />;

  const counts = memoryCounts(view.notes);
  const state = filter ?? firstFilter(counts);
  const notes = shownNotes(view.notes, state, panel.search);
  const isFiltered = hasActiveSearchFilters(panel.search);
  const emptyKind = memoryEmptyKind(panel.search);
  const when = (ms: number) => new Date(ms).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' });
  const settings = desired ?? view.settings;
  const embedding: MemoryEmbeddingSettings = {
    ...DEFAULT_MEMORY_EMBEDDING,
    ...(settings.embedding ?? {}),
  };
  const managed = memoryManaged({ ...view, settings });
  const setEmbedding = (patch: Partial<MemoryEmbeddingSettings>) => setting({ embedding: { ...embedding, ...patch } });
  const pendingEval = memorySettingsPatch(view.settings, settings, { archiveRetentionRaw });
  const retentionInvalid = pendingEval.retentionInvalid;
  const embeddingUrlInvalid = embedding.enabled && !isValidMemoryEmbeddingUrl(embedding.baseUrl);
  const embeddingModelInvalid = embedding.enabled && !isValidMemoryEmbeddingModel(embedding.model);
  const advancedNeedsFix = retentionInvalid || embeddingUrlInvalid || embeddingModelInvalid;
  const canActOnSaved = autoSaveCanActOnSaved(savePhase, pendingEval.changed);
  const options = folderOptions(view.notes, folders);
  const groups = groupOptions(view.notes);
  // Keep a selected folder/group visible in both Add-a-note and Search pickers even if its last note was deleted.
  const addFolderOptions = panel.add.cwd && !options.includes(panel.add.cwd) ? [panel.add.cwd, ...options] : options;
  const selectedFolder = panel.search.scope.startsWith('folder:') ? panel.search.scope.slice('folder:'.length) : undefined;
  const searchFolderOptions = selectedFolder && !options.includes(selectedFolder) ? [selectedFolder, ...options] : options;
  const selectedGroup = panel.search.scope.startsWith('group:') ? panel.search.scope.slice('group:'.length) : undefined;
  const searchGroupOptions = selectedGroup && !groups.includes(selectedGroup) ? [selectedGroup, ...groups] : groups;

  return (
    <div className="long-term-memory">
      <p className="muted small">{m.hint}</p>
      {view.purgedSinceView ? <p className="warn-line small">{m.purgedNotice(view.purgedSinceView)}</p> : null}
      <section className="memory-settings-section" aria-labelledby={managed ? settingsHeadingId : undefined}>
        {managed && (
          <h4 id={settingsHeadingId} className="memory-section-title">
            {m.settingsTitle}
          </h4>
        )}
        <label key="memory-enabled-toggle" className="check-row">
          <input type="checkbox" checked={settings.enabled} disabled={busy} onChange={(e) => setting({ enabled: e.target.checked })} />
          <span>{m.enabled}</span>
        </label>
        {saveError && (
          <div className="autosave-error-row" role="alert">
            <p className="error-line small">{saveError}</p>
            {autoSaveShowsRetry(savePhase) && (
              <button type="button" className="ghost small-button" onClick={retrySave}>
                {t.common.retry}
              </button>
            )}
          </div>
        )}
        {managed && (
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
                {tidyStatus(t, view, when)}
              </span>
              <button
                type="button"
                className="ghost small-button"
                disabled={view.tidying || !counts.active || !view.settings.enabled || !canActOnSaved}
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
                  {advancedNeedsFix ? ` · ${m.advancedNeedsFix}` : ''}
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
                      inputMode="numeric"
                      min={0}
                      max={365}
                      step={1}
                      value={archiveRetentionRaw}
                      aria-invalid={retentionInvalid || undefined}
                      onChange={(e) => handleRetentionChange(e.target.value)}
                    />
                    <span className="muted small">{m.archiveRetentionHint}</span>
                    {retentionInvalid && (
                      <p className="error-line small" role="alert">
                        {m.archiveRetentionError}
                      </p>
                    )}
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
                          aria-invalid={embeddingUrlInvalid || undefined}
                          onChange={(e) => setEmbedding({ baseUrl: e.target.value })}
                        />
                        {embeddingUrlInvalid && (
                          <p className="error-line small" role="alert">
                            {m.embeddingUrlError}
                          </p>
                        )}
                      </label>
                      <label className="memory-tuning-field">
                        <span className="small">{m.embeddingModel}</span>
                        <input
                          type="text"
                          value={embedding.model}
                          placeholder="nomic-embed-text"
                          aria-invalid={embeddingModelInvalid || undefined}
                          onChange={(e) => setEmbedding({ model: e.target.value })}
                        />
                        {embeddingModelInvalid && (
                          <p className="error-line small" role="alert">
                            {m.embeddingModelError}
                          </p>
                        )}
                      </label>
                    </div>
                  )}
                </div>

                <div className="button-row memory-advanced-actions">
                  <button
                    type="button"
                    className="ghost small-button"
                    disabled={view.tidying || !counts.active || !view.settings.enabled || !canActOnSaved}
                    onClick={async () => {
                      setBusy(true);
                      setError('');
                      try {
                        const res = await api.previewTidyMemory();
                        if (mountedRef.current) {
                          setPreview(res.preview);
                          applyServerView(res.view);
                        }
                      } catch (e) {
                        if (mountedRef.current) setError((e as Error).message);
                      } finally {
                        if (mountedRef.current) setBusy(false);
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
        )}
      </section>
      {managed && (
        <>
          <section className="memory-add" aria-labelledby={addHeadingId}>
            <div className="memory-panel-head">
              <h4 id={addHeadingId} className="memory-section-title">
                {m.addTitle}
              </h4>
              <span className="muted small">{m.addScopeHint}</span>
            </div>
            <textarea
              className="memory-note-input"
              rows={2}
              value={panel.add.text}
              maxLength={MEMORY_LIMITS.noteChars}
              aria-label={m.add}
              placeholder={m.addPlaceholder}
              onChange={(e) => dispatch({ type: 'set-add-text', text: e.target.value })}
            />
            <div className="memory-add-controls">
              <label className="memory-field">
                <span className="memory-field-label">{m.scope}</span>
                <select value={panel.add.cwd} onChange={(e) => dispatch({ type: 'set-add-cwd', cwd: e.target.value })}>
                  <option value="">{m.everywhere}</option>
                  {addFolderOptions.map((f) => (
                    <option key={f} value={f} title={f}>
                      {m.folder(f)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="memory-field">
                <span className="memory-field-label">{m.kindLabel}</span>
                <select
                  value={panel.add.kind}
                  onChange={(e) => dispatch({ type: 'set-add-kind', kind: e.target.value as MemoryKind | '' })}
                >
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
                className="primary memory-add-submit"
                disabled={busy || !panel.add.text.trim()}
                onClick={async () => {
                  if (
                    await run(() =>
                      api.addMemoryNote({
                        text: panel.add.text,
                        ...(panel.add.cwd ? { cwd: panel.add.cwd } : {}),
                        ...(panel.add.kind ? { kind: panel.add.kind } : {}),
                      }),
                    )
                  ) {
                    dispatch({ type: 'clear-add-after-submit' });
                    setFilter('active');
                  }
                }}
              >
                {m.add}
              </button>
            </div>
          </section>

          {error && <p className="error-line">{error}</p>}

          <section className="memory-browse-section" aria-labelledby={browseHeadingId}>
            <div className="memory-panel-head">
              <h4 id={browseHeadingId} className="memory-section-title">
                {m.browseTitle}
              </h4>
              <div className="memory-filter-status">
                <span className="muted small" aria-live="polite">
                  {isFiltered ? m.matchCount(notes.length, counts[state]) : ''}
                </span>
                {isFiltered && (
                  <button
                    type="button"
                    className="ghost small-button memory-filter-reset"
                    onClick={() => dispatch({ type: 'reset-search' })}
                  >
                    {m.resetFilters}
                  </button>
                )}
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
            </div>

            <div className="memory-search-panel" role="search" aria-label={m.search}>
              <div
                className="memory-search-box"
                onClick={(e) => {
                  if ((e.target as HTMLElement).closest('button')) return;
                  searchInputRef.current?.focus();
                }}
              >
                <SearchIcon size={16} />
                <input
                  ref={searchInputRef}
                  type="search"
                  className="memory-search"
                  value={panel.search.query}
                  placeholder={m.searchPlaceholder}
                  aria-label={m.search}
                  enterKeyHint="search"
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => dispatch({ type: 'set-search-query', query: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229 && panel.search.query) {
                      e.preventDefault();
                      e.stopPropagation();
                      dispatch({ type: 'set-search-query', query: '' });
                    }
                  }}
                />
                {panel.search.query && (
                  <button
                    type="button"
                    className="icon-button memory-search-clear"
                    aria-label={m.clearSearch}
                    title={m.clearSearch}
                    onClick={() => {
                      dispatch({ type: 'set-search-query', query: '' });
                      searchInputRef.current?.focus();
                    }}
                  >
                    ×
                  </button>
                )}
              </div>

              <div className="memory-filter-grid">
                <label className="memory-field">
                  <span className="memory-field-label">{m.filterScope}</span>
                  <select
                    value={panel.search.scope}
                    onChange={(e) => dispatch({ type: 'set-search-scope', scope: e.target.value as MemoryScopeFilter })}
                  >
                    <option value="all">{m.allScopes}</option>
                    <option value="everywhere">{m.everywhere}</option>
                    {searchFolderOptions.map((f) => (
                      <option key={f} value={`folder:${f}`} title={f}>
                        {m.folder(f)}
                      </option>
                    ))}
                    {searchGroupOptions.map((g) => (
                      <option key={g} value={`group:${g}`} title={g}>
                        {m.groupScope(g)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="memory-field">
                  <span className="memory-field-label">{m.filterKind}</span>
                  <select
                    value={panel.search.kind}
                    onChange={(e) => dispatch({ type: 'set-search-kind', kind: e.target.value as MemoryKindFilter })}
                  >
                    <option value="all">{m.allKinds}</option>
                    <option value="none">{m.kindNone}</option>
                    {MEMORY_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {m.kinds[k]}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>

            {notes.length ? (
              <ul className="memory-list">
                {notes.map((n) => (
                  <NoteRow key={n.id} note={n} view={view} options={options} when={when} busy={busy} run={run} />
                ))}
              </ul>
            ) : emptyKind === 'no-match' ? (
              <div className="memory-empty-state">
                <p className="muted small">{m.noMatch}</p>
                <button type="button" className="ghost small-button memory-filter-reset" onClick={() => dispatch({ type: 'reset-search' })}>
                  {m.resetFilters}
                </button>
              </div>
            ) : (
              <p className="muted small">{m.empty[state]}</p>
            )}
          </section>
        </>
      )}
      {!managed && error && <p className="error-line">{error}</p>}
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
          <div className="button-row memory-edit-controls">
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
