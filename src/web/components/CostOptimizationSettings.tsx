import { useEffect, useState } from 'react';
import {
  DEFAULT_WORKSPACE_INDEX_MAX_FILE_KB,
  DEFAULT_WORKSPACE_INDEX_MAX_FILES,
  DEFAULT_WORKSPACE_INDEX_MIN_FILES,
  type CostOptimizationSettingsView,
  type CostOptimizationUpdate,
  type CostProxyLevel,
} from '../../shared/types';
import { api } from '../api';
import { useI18n, useT } from '../i18n';
import { siteDocUrl } from '../siteDocs';
import { LibraryCategory } from './ToolsSettings';

const LEVELS: readonly Exclude<CostProxyLevel, 'off'>[] = ['light', 'medium', 'heavy'];

/**
 * Settings → Tools → Tool library → Token cost optimization (`#/settings/tools/cost`):
 * - Loopback LLM tool-output compaction proxy (`costProxy`, default `'medium'`), applying
 *   zero-cache-invalidation cross-tool pointers, test-log trimming, and grep grouping.
 * - Read-only SQLite workspace metadata index (`workspace_index`, default on, attached when the
 *   workspace has at least `workspaceIndexMinFiles` indexable files, default 10).
 */
export function CostOptimizationSection() {
  const { lang } = useI18n();
  const t = useT();
  const c = t.tools.costOptimization;
  const [view, setView] = useState<CostOptimizationSettingsView>();
  const [proxyOn, setProxyOn] = useState(true);
  const [level, setLevel] = useState<Exclude<CostProxyLevel, 'off'>>('medium');
  const [indexOn, setIndexOn] = useState(true);
  const [minFiles, setMinFiles] = useState(String(DEFAULT_WORKSPACE_INDEX_MIN_FILES));
  const [maxFileKb, setMaxFileKb] = useState(String(DEFAULT_WORKSPACE_INDEX_MAX_FILE_KB));
  const [maxFiles, setMaxFiles] = useState(String(DEFAULT_WORKSPACE_INDEX_MAX_FILES));
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');

  const show = (v: CostOptimizationSettingsView) => {
    setView(v);
    setProxyOn(v.costProxy !== 'off');
    if (v.costProxy !== 'off') setLevel(v.costProxy);
    setIndexOn(v.workspaceIndex);
    setMinFiles(String(v.workspaceIndexMinFiles));
    setMaxFileKb(String(v.workspaceIndexMaxFileKb));
    setMaxFiles(String(v.workspaceIndexMaxFiles));
  };

  useEffect(() => {
    api.costOptimizationSettings().then(show, (e: Error) => setError(e.message));
  }, []);

  const parseIntField = (raw: string, min: number, max: number) => {
    const n = /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
    return { n, valid: Number.isSafeInteger(n) && n >= min && n <= max };
  };
  const minParsed = parseIntField(minFiles, 0, 100_000);
  const maxKbParsed = parseIntField(maxFileKb, 64, 20_480);
  const maxFilesParsed = parseIntField(maxFiles, 100, 200_000);
  const fieldError = !indexOn
    ? ''
    : !minParsed.valid
      ? c.minFilesError
      : !maxKbParsed.valid
        ? c.maxFileKbError
        : !maxFilesParsed.valid
          ? c.maxFilesError
          : '';
  const allValid = !fieldError;
  const desiredProxy: CostProxyLevel = proxyOn ? level : 'off';
  const proxyChanged = Boolean(view) && desiredProxy !== view!.costProxy;
  const indexToggleChanged = Boolean(view) && indexOn !== view!.workspaceIndex;
  const minChanged = Boolean(view) && indexOn && minParsed.valid && minParsed.n !== view!.workspaceIndexMinFiles;
  const maxKbChanged = Boolean(view) && indexOn && maxKbParsed.valid && maxKbParsed.n !== view!.workspaceIndexMaxFileKb;
  const maxFilesChanged = Boolean(view) && indexOn && maxFilesParsed.valid && maxFilesParsed.n !== view!.workspaceIndexMaxFiles;
  const changed = proxyChanged || indexToggleChanged || minChanged || maxKbChanged || maxFilesChanged;

  const save = async () => {
    if (fieldError) {
      setError(fieldError);
      return;
    }
    const patch: CostOptimizationUpdate = {};
    if (proxyChanged) patch.costProxy = desiredProxy;
    if (indexToggleChanged) patch.workspaceIndex = indexOn;
    if (minChanged) patch.workspaceIndexMinFiles = minParsed.n;
    if (maxKbChanged) patch.workspaceIndexMaxFileKb = maxKbParsed.n;
    if (maxFilesChanged) patch.workspaceIndexMaxFiles = maxFilesParsed.n;
    if (!Object.keys(patch).length) return;

    setBusy(true);
    setError('');
    try {
      show(await api.updateCostOptimizationSettings(patch));
      setDone(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <LibraryCategory item="cost" title={c.title} hint={t.tools.categories.cost}>
      <p className="muted small">
        {c.hint}{' '}
        <a href={siteDocUrl(lang, 'tokenCostOptimization')} target="_blank" rel="noreferrer">
          {c.docsLabel}
        </a>
      </p>
      {view?.costProxySource === 'env' && <p className="muted small">{c.proxyFromEnv}</p>}
      {view?.workspaceIndexSource === 'env' && <p className="muted small">{c.indexFromEnv}</p>}

      <label className="check-row">
        <input
          type="checkbox"
          checked={proxyOn}
          disabled={!view || busy}
          onChange={(e) => {
            setProxyOn(e.target.checked);
            setDone(false);
          }}
        />
        <span>{c.proxyLabel}</span>
      </label>

      {proxyOn && (
        <div className="field">
          <label className="small" htmlFor="cost-opt-level">
            {c.levelLabel}
          </label>
          <select
            id="cost-opt-level"
            value={level}
            disabled={!view || busy}
            onChange={(e) => {
              setLevel(e.target.value as Exclude<CostProxyLevel, 'off'>);
              setDone(false);
            }}
          >
            {LEVELS.map((l) => (
              <option key={l} value={l}>
                {c.levels[l]}
              </option>
            ))}
          </select>
        </div>
      )}

      <label className="check-row">
        <input
          type="checkbox"
          checked={indexOn}
          disabled={!view || busy}
          onChange={(e) => {
            setIndexOn(e.target.checked);
            setError('');
            setDone(false);
          }}
        />
        <span>{c.indexLabel}</span>
      </label>

      {indexOn && (
        <>
          <div className="field">
            <label className="small" htmlFor="cost-opt-min-files">
              {c.minFilesLabel}
            </label>
            <input
              id="cost-opt-min-files"
              type="number"
              min={0}
              max={100000}
              step={10}
              value={minFiles}
              disabled={!view || busy}
              onChange={(e) => {
                setMinFiles(e.target.value);
                setError('');
                setDone(false);
              }}
            />
            <span className="muted small">{c.minFilesHint}</span>
          </div>
          <div className="field">
            <label className="small" htmlFor="cost-opt-max-file-kb">
              {c.maxFileKbLabel}
            </label>
            <input
              id="cost-opt-max-file-kb"
              type="number"
              min={64}
              max={20480}
              step={128}
              value={maxFileKb}
              disabled={!view || busy}
              onChange={(e) => {
                setMaxFileKb(e.target.value);
                setError('');
                setDone(false);
              }}
            />
            <span className="muted small">{c.maxFileKbHint}</span>
          </div>
          <div className="field">
            <label className="small" htmlFor="cost-opt-max-files">
              {c.maxFilesLabel}
            </label>
            <input
              id="cost-opt-max-files"
              type="number"
              min={100}
              max={200000}
              step={1000}
              value={maxFiles}
              disabled={!view || busy}
              onChange={(e) => {
                setMaxFiles(e.target.value);
                setError('');
                setDone(false);
              }}
            />
            <span className="muted small">{c.maxFilesHint}</span>
          </div>
        </>
      )}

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
          <strong className="small">{c.safetyTitle}</strong>
          <ul className="small">
            {c.safety.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      </div>

      {(fieldError || error) && <p className="error-line">{fieldError || error}</p>}
      <div className="button-row">
        <span className="muted small" role="status">
          {done && !changed ? t.tools.saved : ''}
        </span>
        <button className="primary" disabled={!view || busy || !changed || !allValid} onClick={() => void save()}>
          {t.common.save}
        </button>
      </div>
    </LibraryCategory>
  );
}
