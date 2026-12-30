import { useEffect, useId, useMemo, useState } from 'react';
import '../generativeUi.css';
import type { UiAnswerValue, UiComponent, UiPart, UiScalar, UiSpec } from '../../shared/types';
import { uiPlainText, walkUiComponents, walkVisibleUiComponents, type StreamingUiPreview } from '../../shared/ui';
import { delegateUiAllowed, delegateUiValues } from '../../shared/communication';
import { interpolateUiText, isUiVisible, resolveUiEnv, type ExprValue } from '../../shared/uiExpr';
import { api } from '../api';
import { useT } from '../i18n';
import { CopyButton } from './CopyButton';
import { LogoSpinner } from './Logo';
import { Markdown } from './Markdown';
import { RelayUiChart } from './RelayUiChart';

type CardState = 'display' | 'waiting' | 'later' | 'answered' | 'closed';

function cardStateOf(part: UiPart, waiting: boolean, later: boolean): CardState {
  if (!part.asks) return 'display';
  if (part.answer) return 'answered';
  if (waiting) return 'waiting';
  if (later) return 'later';
  return 'closed';
}

function initialValues(spec: UiSpec, saved?: Record<string, UiAnswerValue>): Record<string, UiAnswerValue> {
  const out: Record<string, UiAnswerValue> = {};
  if (spec.state) {
    for (const [k, v] of Object.entries(spec.state)) out[k] = v;
  }
  walkUiComponents(spec.components, (c) => {
    if (c.type === 'choice') {
      if (out[c.id] === undefined) {
        if (c.default !== undefined) out[c.id] = c.default;
        else if (c.multiple) out[c.id] = [];
        else {
          const rec = c.options.find((o) => o.recommended);
          if (rec) out[c.id] = rec.value;
        }
      }
    } else if (c.type === 'comparison' && c.selectable && c.id) {
      if (out[c.id] === undefined) {
        const rec = c.options.find((o) => o.recommended);
        if (c.default !== undefined) out[c.id] = c.default;
        else if (rec) out[c.id] = rec.value;
      }
    } else if (c.type === 'input') {
      if (out[c.id] === undefined && c.default !== undefined) out[c.id] = c.default;
    } else if (c.type === 'select') {
      if (out[c.id] === undefined) out[c.id] = c.default ?? c.options[0]?.value ?? '';
    } else if (c.type === 'toggle') {
      if (out[c.id] === undefined) out[c.id] = Boolean(c.default);
    } else if (c.type === 'slider') {
      if (out[c.id] === undefined) out[c.id] = c.default ?? c.min;
    } else if (c.type === 'rank') {
      if (out[c.id] === undefined) out[c.id] = c.items.map((it) => it.value);
    }
  });
  if (saved) Object.assign(out, saved);
  return out;
}

const draftKey = (messageId: string, partId: string) => `relay:ui-draft:${messageId}:${partId}`;

function readDraft(messageId: string, partId: string): Record<string, UiAnswerValue> | undefined {
  try {
    const raw = sessionStorage.getItem(draftKey(messageId, partId));
    return raw ? (JSON.parse(raw) as Record<string, UiAnswerValue>) : undefined;
  } catch {
    return undefined;
  }
}

function writeDraft(messageId: string, partId: string, values?: Record<string, UiAnswerValue>): void {
  try {
    if (values) sessionStorage.setItem(draftKey(messageId, partId), JSON.stringify(values));
    else sessionStorage.removeItem(draftKey(messageId, partId));
  } catch {
    /* ignore storage failures */
  }
}

/** Progressive skeleton card shown while a `relay-ui` or `relay-html` block is still streaming. */
export function StreamingUiCard({
  preview,
  mentions,
  mediaBase,
  downloadBase,
  onPreview,
}: {
  preview: StreamingUiPreview;
  mentions: string[];
  mediaBase?: string;
  downloadBase?: string;
  onPreview?: (path: string) => void;
}) {
  const t = useT();
  const g = t.generativeUi;
  const emptyEnv = useMemo(() => new Map<string, ExprValue>(), []);
  const [showLiveCode, setShowLiveCode] = useState(false);
  return (
    <section className="ui-card" aria-busy="true">
      <header className="ui-card-head">
        <div className="ui-card-titles">
          <h3 className="ui-card-title">{preview.title ?? (preview.kind === 'html' ? g.preparingCanvas : g.preparingCard)}</h3>
          {preview.subtitle && <p className="ui-card-sub">{preview.subtitle}</p>}
          {preview.kind === 'html' && preview.lineCount ? <p className="ui-card-sub">{g.streamingProgress(preview.lineCount)}</p> : null}
        </div>
        <div className="ui-card-tools">
          {preview.kind === 'html' && preview.code && (
            <button type="button" className="ghost small-button" onClick={() => setShowLiveCode((v) => !v)}>
              {showLiveCode ? g.hideLiveCode : g.showLiveCode}
            </button>
          )}
          <LogoSpinner size={16} />
        </div>
      </header>
      {preview.components?.length ? (
        preview.components.map((c, idx) => (
          <UiNode
            key={idx}
            component={c}
            env={emptyEnv}
            values={{}}
            editable={false}
            onChange={() => {}}
            mentions={mentions}
            mediaBase={mediaBase}
            downloadBase={downloadBase}
            onPreview={onPreview}
          />
        ))
      ) : preview.kind === 'html' && showLiveCode && preview.code ? (
        <pre className="ui-plain-pre ui-streaming-code">{preview.code}</pre>
      ) : (
        <>
          <div className="ui-skel-row" />
          <div className="ui-skel-row" style={{ height: 76 }} />
        </>
      )}
    </section>
  );
}

/** Native declarative Generative UI card (`relay-ui`). Zero agent JS; obeys Design Language v1. */
export function RelayUiCard({
  part,
  convId,
  messageId,
  agentName,
  waiting,
  othersWaiting,
  later,
  connected = true,
  chatRunning = false,
  mentions,
  mediaBase,
  downloadBase,
  onPreview,
  onPrefill,
  onExplainChoices,
}: {
  part: UiPart;
  convId: string;
  messageId: string;
  agentName: string;
  waiting: boolean;
  othersWaiting?: string;
  later?: boolean;
  connected?: boolean;
  chatRunning?: boolean;
  mentions: string[];
  mediaBase?: string;
  downloadBase?: string;
  onPreview?: (path: string) => void;
  onPrefill?: (text: string) => void;
  onExplainChoices?: () => void;
}) {
  const t = useT();
  const g = t.generativeUi;
  const headingId = useId();
  const state = cardStateOf(part, waiting, Boolean(later));
  const editable = state === 'display' || state === 'waiting';

  const [values, setValues] = useState<Record<string, UiAnswerValue>>(() =>
    initialValues(part.spec, part.answer?.values ?? (state === 'waiting' ? readDraft(messageId, part.id) : undefined)),
  );
  const [plainMode, setPlainMode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (part.answer) {
      setValues(initialValues(part.spec, part.answer.values));
      writeDraft(messageId, part.id);
    }
  }, [part.answer, part.spec, messageId, part.id]);

  const scalarEnv = useMemo(() => {
    const scalars: Record<string, UiScalar | string[] | undefined> = { ...part.spec.state, ...values };
    return resolveUiEnv(scalars, part.spec.computed);
  }, [part.spec.state, part.spec.computed, values]);

  const setField = (id: string, val: UiAnswerValue) => {
    setValues((prev) => {
      const next = { ...prev, [id]: val };
      if (state === 'waiting') writeDraft(messageId, part.id, next);
      return next;
    });
    setError('');
  };

  const submitValues = async (override?: Record<string, UiAnswerValue>, delegated = false) => {
    if (state !== 'waiting' || busy) return;
    setBusy(true);
    setError('');
    try {
      await api.answerUi(convId, messageId, part.id, override ?? values, delegated);
      writeDraft(messageId, part.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const canDelegate = delegateUiAllowed({
    waiting: state === 'waiting',
    plainMode,
    running: chatRunning,
    connected,
    unattended: false,
    restrictedCard: false,
  });

  const delegateToTeam = () => {
    const recommended = delegateUiValues(part.spec, g.delegateFallback);
    setValues(recommended);
    void submitValues(recommended, true);
  };

  const hasExplicitSubmitAction = useMemo(() => {
    let hasSubmitBtn = false;
    walkVisibleUiComponents(part.spec.components, scalarEnv, (c) => {
      if (c.type === 'actions' && c.buttons.some((b) => b.behavior === 'submit')) hasSubmitBtn = true;
    });
    return hasSubmitBtn;
  }, [part.spec.components, scalarEnv]);

  const plainText = useMemo(() => uiPlainText(part.spec, part.answer), [part.spec, part.answer]);
  const titleText = part.spec.title ? interpolateUiText(part.spec.title, scalarEnv) : undefined;
  const subText = part.spec.subtitle ? interpolateUiText(part.spec.subtitle, scalarEnv) : undefined;

  return (
    <section
      className={`ui-card ui-card-${state}`}
      id={state === 'waiting' ? `ask-${messageId}` : undefined}
      aria-labelledby={titleText ? headingId : undefined}
    >
      <header className="ui-card-head">
        <div className="ui-card-titles">
          {titleText && (
            <h3 className="ui-card-title" id={headingId}>
              {titleText}
            </h3>
          )}
          {subText && <p className="ui-card-sub">{subText}</p>}
        </div>
        <div className="ui-card-tools">
          {state === 'waiting' && <span className="ui-status-chip info">● {g.waiting}</span>}
          {state === 'answered' && <span className="ui-status-chip ok">✓ {g.answered}</span>}
          {state === 'closed' && <span className="ui-status-chip muted">{g.closed}</span>}
          {state === 'later' && <span className="ui-status-chip muted">{g.later}</span>}
          <button type="button" className="ghost small-button ui-plain-toggle" onClick={() => setPlainMode((m) => !m)}>
            {plainMode ? g.interactiveView : g.plainView}
          </button>
        </div>
      </header>

      {state === 'waiting' && othersWaiting && <p className="muted small">{t.stepCard.othersWaiting(othersWaiting, agentName)}</p>}

      {plainMode ? (
        <pre className="ui-plain-pre">{plainText}</pre>
      ) : (
        <>
          {part.spec.components.map((c, idx) =>
            isUiVisible(c.visibleWhen, scalarEnv) ? (
              <UiNode
                key={idx}
                component={c}
                env={scalarEnv}
                values={values}
                editable={editable && !busy}
                onChange={setField}
                onInstantSubmit={state === 'waiting' ? (k, v) => void submitValues({ ...values, [k]: v }) : undefined}
                onPrefill={onPrefill}
                mentions={mentions}
                mediaBase={mediaBase}
                downloadBase={downloadBase}
                onPreview={onPreview}
              />
            ) : null,
          )}
        </>
      )}

      {part.answer && (
        <div className="ui-answer-summary">
          <strong>{g.selectedLabel}</strong> {part.answer.summary}
        </div>
      )}

      {state === 'waiting' && !plainMode && !hasExplicitSubmitAction && (
        <div className="ui-actions-row ui-submit-bar">
          <div className="ui-helper-actions">
            {canDelegate && (
              <button type="button" className="ghost small-button" disabled={busy} title={g.delegateTitle} onClick={delegateToTeam}>
                {g.delegateButton}
              </button>
            )}
            {onExplainChoices && (
              <button type="button" className="ghost small-button" disabled={busy} title={g.explainTitle} onClick={onExplainChoices}>
                {g.explainButton}
              </button>
            )}
          </div>
          <button type="button" className="primary small-button" disabled={busy} onClick={() => void submitValues()}>
            {busy ? t.common.sending : (part.spec.submit ?? g.submit)}
          </button>
        </div>
      )}

      {state === 'waiting' && !plainMode && hasExplicitSubmitAction && (canDelegate || onExplainChoices) && (
        <div className="ui-actions-row ui-delegate-bar">
          {canDelegate && (
            <button type="button" className="ghost small-button" disabled={busy} title={g.delegateTitle} onClick={delegateToTeam}>
              {g.delegateButton}
            </button>
          )}
          {onExplainChoices && (
            <button type="button" className="ghost small-button" disabled={busy} title={g.explainTitle} onClick={onExplainChoices}>
              {g.explainButton}
            </button>
          )}
        </div>
      )}

      {part.dropped ? <p className="muted small">{g.droppedNotice(part.dropped)}</p> : null}
      {error && (
        <p className="error-line" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function UiNode({
  component,
  env,
  values,
  editable,
  onChange,
  onInstantSubmit,
  onPrefill,
  mentions,
  mediaBase,
  downloadBase,
  onPreview,
}: {
  component: UiComponent;
  env: ReadonlyMap<string, ExprValue>;
  values: Record<string, UiAnswerValue>;
  editable: boolean;
  onChange: (id: string, val: UiAnswerValue) => void;
  onInstantSubmit?: (id: string, val: UiAnswerValue) => void;
  onPrefill?: (text: string) => void;
  mentions: string[];
  mediaBase?: string;
  downloadBase?: string;
  onPreview?: (path: string) => void;
}) {
  const t = useT();
  const g = t.generativeUi;

  switch (component.type) {
    case 'metrics':
      return (
        <div className="ui-metrics">
          {component.items.map((it, idx) => (
            <div key={idx} className="ui-metric">
              <span className="ui-metric-label">{interpolateUiText(it.label, env)}</span>
              <span className={`ui-metric-val${it.tone && it.tone !== 'neutral' ? ` ui-tone-${it.tone}` : ''}`}>
                {interpolateUiText(it.value, env)}
                {it.unit ? ` ${it.unit}` : ''}
              </span>
              {(it.delta || it.note) && (
                <div className="ui-metric-foot">
                  {it.delta && (
                    <span className={it.tone && it.tone !== 'neutral' ? `ui-tone-${it.tone}` : ''}>{interpolateUiText(it.delta, env)}</span>
                  )}
                  {it.note && <span>{interpolateUiText(it.note, env)}</span>}
                </div>
              )}
              {it.sparkline && it.sparkline.length > 1 && <Sparkline values={it.sparkline} />}
            </div>
          ))}
        </div>
      );

    case 'chart':
      return <RelayUiChart component={component} env={env} />;

    case 'table':
      return <UiTable component={component} />;

    case 'comparison':
      return (
        <UiComparison
          component={component}
          value={component.id ? (values[component.id] as string | undefined) : undefined}
          editable={editable}
          onChange={onChange}
        />
      );

    case 'timeline':
      return (
        <div className="ui-timeline">
          {component.items.map((it, idx) => (
            <div key={idx} className="ui-tl-item">
              <span className={`ui-tl-dot ${it.status}`} aria-hidden />
              <div>
                <strong>{interpolateUiText(it.title, env)}</strong>
                {it.meta && <span className="muted small"> · {interpolateUiText(it.meta, env)}</span>}
                {it.detail && <div className="muted small">{interpolateUiText(it.detail, env)}</div>}
              </div>
            </div>
          ))}
        </div>
      );

    case 'callout':
      return (
        <div className={`ui-callout ${component.tone}`}>
          {component.title && <strong>{interpolateUiText(component.title, env)}</strong>}
          <Markdown
            text={interpolateUiText(component.text, env)}
            mentions={mentions}
            mediaBase={mediaBase}
            downloadBase={downloadBase}
            onPreview={onPreview}
          />
        </div>
      );

    case 'markdown':
      return (
        <Markdown
          text={interpolateUiText(component.text, env)}
          mentions={mentions}
          mediaBase={mediaBase}
          downloadBase={downloadBase}
          onPreview={onPreview}
        />
      );

    case 'kv':
      return (
        <div className="ui-kv">
          {component.items.map((it, idx) => {
            const val = interpolateUiText(it.value, env);
            return (
              <div key={idx} className="ui-kv-row">
                <span className="ui-kv-key">{interpolateUiText(it.key, env)}</span>
                <span className={`ui-kv-val${it.mono ? ' mono' : ''}`}>
                  {val}
                  {it.copyable && <CopyButton text={() => val} className="ghost small-button" />}
                </span>
              </div>
            );
          })}
        </div>
      );

    case 'tabs':
      return (
        <UiTabs
          component={component}
          env={env}
          values={values}
          editable={editable}
          onChange={onChange}
          onInstantSubmit={onInstantSubmit}
          onPrefill={onPrefill}
          mentions={mentions}
          mediaBase={mediaBase}
          downloadBase={downloadBase}
          onPreview={onPreview}
        />
      );

    case 'accordion':
      return (
        <div className="ui-accordion">
          {component.items.map((it) => (
            <details key={it.id} className="ui-acc-item" open={it.open}>
              <summary>
                <span>{interpolateUiText(it.title, env)}</span>
                {it.summary && <span className="muted small">{interpolateUiText(it.summary, env)}</span>}
              </summary>
              <div className="ui-acc-body">
                {it.components.map((child, cIdx) =>
                  isUiVisible(child.visibleWhen, env) ? (
                    <UiNode
                      key={cIdx}
                      component={child}
                      env={env}
                      values={values}
                      editable={editable}
                      onChange={onChange}
                      onInstantSubmit={onInstantSubmit}
                      onPrefill={onPrefill}
                      mentions={mentions}
                      mediaBase={mediaBase}
                      downloadBase={downloadBase}
                      onPreview={onPreview}
                    />
                  ) : null,
                )}
              </div>
            </details>
          ))}
        </div>
      );

    case 'grid':
      return (
        <div className={`ui-grid cols-${component.columns}`}>
          {component.components.map((child, idx) =>
            isUiVisible(child.visibleWhen, env) ? (
              <UiNode
                key={idx}
                component={child}
                env={env}
                values={values}
                editable={editable}
                onChange={onChange}
                onInstantSubmit={onInstantSubmit}
                onPrefill={onPrefill}
                mentions={mentions}
                mediaBase={mediaBase}
                downloadBase={downloadBase}
                onPreview={onPreview}
              />
            ) : null,
          )}
        </div>
      );

    case 'choice':
      return (
        <UiChoice
          component={component}
          value={values[component.id]}
          editable={editable}
          onChange={onChange}
          onInstantSubmit={onInstantSubmit}
        />
      );

    case 'input': {
      const val = values[component.id] ?? '';
      return (
        <label className="ui-field">
          <span className="ui-field-label">
            <span>{component.label}</span>
            {component.required && <span className="muted small">*</span>}
          </span>
          {component.kind === 'textarea' ? (
            <textarea
              className="ui-textarea"
              rows={3}
              value={String(val)}
              placeholder={component.placeholder}
              disabled={!editable}
              onChange={(e) => onChange(component.id, e.target.value)}
            />
          ) : (
            <input
              className="ui-input"
              type={component.kind}
              value={String(val)}
              min={component.min}
              max={component.max}
              placeholder={component.placeholder}
              disabled={!editable}
              onChange={(e) =>
                onChange(component.id, component.kind === 'number' ? (e.target.value === '' ? '' : Number(e.target.value)) : e.target.value)
              }
            />
          )}
        </label>
      );
    }

    case 'select':
      return (
        <label className="ui-field">
          <span className="ui-field-label">{component.label}</span>
          <select
            className="ui-select"
            value={String(values[component.id] ?? '')}
            disabled={!editable}
            onChange={(e) => onChange(component.id, e.target.value)}
          >
            {component.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      );

    case 'toggle':
      return (
        <label className="ui-toggle-row">
          <span>
            <span>{component.label}</span>
            {component.description && (
              <span className="muted small" style={{ display: 'block' }}>
                {component.description}
              </span>
            )}
          </span>
          <input
            type="checkbox"
            checked={Boolean(values[component.id])}
            disabled={!editable}
            onChange={(e) => onChange(component.id, e.target.checked)}
          />
        </label>
      );

    case 'slider': {
      const n = typeof values[component.id] === 'number' ? (values[component.id] as number) : (component.default ?? component.min);
      return (
        <label className="ui-slider-box">
          <span className="ui-field-label">
            <span>{component.label}</span>
            <span style={{ fontFamily: 'var(--mono)' }}>
              {n.toLocaleString('en-US')}
              {component.unit ? ` ${component.unit}` : ''}
            </span>
          </span>
          <input
            type="range"
            min={component.min}
            max={component.max}
            step={component.step ?? 1}
            value={n}
            disabled={!editable}
            onChange={(e) => onChange(component.id, Number(e.target.value))}
          />
        </label>
      );
    }

    case 'rank': {
      const order = Array.isArray(values[component.id]) ? (values[component.id] as string[]) : component.items.map((it) => it.value);
      const byVal = new Map(component.items.map((it) => [it.value, it]));
      const move = (idx: number, dir: -1 | 1) => {
        const to = idx + dir;
        if (to < 0 || to >= order.length) return;
        const next = [...order];
        [next[idx], next[to]] = [next[to]!, next[idx]!];
        onChange(component.id, next);
      };
      return (
        <div className="ui-field">
          <span className="ui-field-label">{component.label}</span>
          <div className="ui-rank-list">
            {order.map((val, idx) => {
              const item = byVal.get(val);
              if (!item) return null;
              return (
                <div key={val} className="ui-rank-item">
                  <span className="ui-rank-num">{idx + 1}.</span>
                  <div className="ui-rank-text">
                    <strong>{item.label}</strong>
                    {item.description && <div className="muted small">{item.description}</div>}
                  </div>
                  {editable && (
                    <div className="ui-rank-btns">
                      <button
                        type="button"
                        className="ghost small-button"
                        disabled={idx === 0}
                        aria-label={g.moveUp}
                        onClick={() => move(idx, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="ghost small-button"
                        disabled={idx === order.length - 1}
                        aria-label={g.moveDown}
                        onClick={() => move(idx, 1)}
                      >
                        ↓
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      );
    }

    case 'actions':
      return (
        <div className="ui-actions-row">
          {component.buttons.map((b, idx) => (
            <button
              key={idx}
              type="button"
              className={`${b.style === 'primary' ? 'primary' : 'ghost'} small-button`}
              disabled={b.behavior === 'prefill' ? !onPrefill : !editable || !onInstantSubmit}
              onClick={() => {
                if (b.behavior === 'prefill') {
                  onPrefill?.(b.prompt ?? b.label);
                } else if (onInstantSubmit) {
                  onInstantSubmit(component.id ?? '__action', b.value ?? b.label);
                }
              }}
            >
              {b.label}
            </button>
          ))}
        </div>
      );
  }
}

function Sparkline({ values }: { values: number[] }) {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values
    .map((v, i) => `${((i / (values.length - 1)) * 100).toFixed(1)},${(22 - ((v - min) / span) * 18).toFixed(1)}`)
    .join(' ');
  return (
    <svg viewBox="0 0 100 24" style={{ width: '100%', height: 22, marginTop: 4 }} aria-hidden>
      <polyline points={pts} fill="none" stroke="var(--info)" strokeWidth="1.8" strokeLinejoin="round" />
    </svg>
  );
}

function UiTable({ component }: { component: Extract<UiComponent, { type: 'table' }> }) {
  const t = useT();
  const g = t.generativeUi;
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? component.rows.filter((r) =>
          component.columns.some((col) =>
            String(r[col.key] ?? '')
              .toLowerCase()
              .includes(q),
          ),
        )
      : component.rows;
    if (!sort) return filtered;
    return [...filtered].sort((a, b) => {
      const av = a[sort.key];
      const bv = b[sort.key];
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * sort.dir;
      return String(av ?? '').localeCompare(String(bv ?? '')) * sort.dir;
    });
  }, [component.rows, component.columns, query, sort]);

  const toCsv = () => {
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    return [
      component.columns.map((c) => esc(c.label)).join(','),
      ...rows.map((r) => component.columns.map((c) => esc(r[c.key])).join(',')),
    ].join('\n');
  };

  const toggleSort = (key: string) => setSort((prev) => (prev?.key === key ? { key, dir: prev.dir === 1 ? -1 : 1 } : { key, dir: 1 }));

  return (
    <div className="ui-table-wrap">
      {(component.searchable || component.rows.length > 4) && (
        <div className="ui-table-bar">
          <input className="ui-table-search" value={query} placeholder={g.filterPlaceholder} onChange={(e) => setQuery(e.target.value)} />
          <CopyButton text={toCsv} className="ghost small-button" label={g.copyCsv} />
        </div>
      )}
      <div className="ui-table-scroll">
        <table className="ui-table">
          <thead>
            <tr>
              {component.columns.map((col) => (
                <th
                  key={col.key}
                  className={`${col.sortable !== false ? 'sortable ' : ''}${col.align ? `align-${col.align}` : col.kind === 'number' ? 'align-right' : ''}`}
                  onClick={() => col.sortable !== false && toggleSort(col.key)}
                >
                  {col.label}
                  {sort?.key === col.key ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length ? (
              rows.map((r, rIdx) => (
                <tr key={rIdx}>
                  {component.columns.map((col) => {
                    const v = r[col.key];
                    const cls = col.align ? `align-${col.align}` : col.kind === 'number' ? 'align-right' : '';
                    return (
                      <td key={col.key} className={cls}>
                        {col.kind === 'badge' ? <span className="ui-badge">{String(v ?? '')}</span> : String(v ?? '')}
                      </td>
                    );
                  })}
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={component.columns.length} className="muted small" style={{ textAlign: 'center' }}>
                  {g.noMatchingRows}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function UiComparison({
  component,
  value,
  editable,
  onChange,
}: {
  component: Extract<UiComponent, { type: 'comparison' }>;
  value: string | undefined;
  editable: boolean;
  onChange: (id: string, val: UiAnswerValue) => void;
}) {
  const t = useT();
  const g = t.generativeUi;
  const [diffOnly, setDiffOnly] = useState(false);

  const visibleCols = useMemo(() => {
    return component.columns
      .map((label, idx) => ({ label, idx }))
      .filter(({ idx }) => {
        if (!diffOnly) return true;
        const vals = new Set(component.options.map((o) => o.cells[idx] ?? ''));
        return vals.size > 1;
      });
  }, [component.columns, component.options, diffOnly]);

  return (
    <div className="ui-field">
      <div className="ui-field-label">
        <span>{component.label ?? ''}</span>
        {component.columns.length > 1 && (
          <button type="button" className="ghost small-button" aria-pressed={diffOnly} onClick={() => setDiffOnly((d) => !d)}>
            {diffOnly ? g.showAllRows : g.diffOnly}
          </button>
        )}
      </div>
      <div className="ui-choice-grid" role={component.selectable ? 'radiogroup' : undefined}>
        {component.options.map((o) => {
          const selected = Boolean(component.selectable && value === o.value);
          const inner = (
            <>
              <div className="ui-choice-top">
                <span className="ui-choice-title">{o.title}</span>
                {o.recommended && <span className="ui-status-chip ok">{g.recommended}</span>}
              </div>
              {o.subtitle && <p className="ui-choice-desc">{o.subtitle}</p>}
              {visibleCols.length > 0 && (
                <div className="ui-choice-cells">
                  {visibleCols.map(({ label, idx }) => (
                    <div key={idx} className="ui-choice-cell">
                      <span className="ui-choice-cell-k">{label}</span>
                      <span className="ui-choice-cell-v">{o.cells[idx] ?? '—'}</span>
                    </div>
                  ))}
                </div>
              )}
              {(o.pros?.length || o.cons?.length) && (
                <ul className="ui-choice-list">
                  {o.pros?.map((p, i) => (
                    <li key={`p${i}`}>＋ {p}</li>
                  ))}
                  {o.cons?.map((c, i) => (
                    <li key={`c${i}`}>－ {c}</li>
                  ))}
                </ul>
              )}
            </>
          );
          if (component.selectable && component.id) {
            return (
              <button
                key={o.value}
                type="button"
                role="radio"
                aria-checked={selected}
                className={`ui-choice-card${selected ? ' selected' : ''}`}
                disabled={!editable}
                onClick={() => onChange(component.id!, o.value)}
              >
                {inner}
              </button>
            );
          }
          return (
            <div key={o.value} className="ui-choice-card">
              {inner}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function UiChoice({
  component,
  value,
  editable,
  onChange,
  onInstantSubmit,
}: {
  component: Extract<UiComponent, { type: 'choice' }>;
  value: UiAnswerValue | undefined;
  editable: boolean;
  onChange: (id: string, val: UiAnswerValue) => void;
  onInstantSubmit?: (id: string, val: UiAnswerValue) => void;
}) {
  const t = useT();
  const g = t.generativeUi;
  const [otherText, setOtherText] = useState('');
  const selectedSet = useMemo(() => {
    if (component.multiple) return new Set(Array.isArray(value) ? value : []);
    return new Set(typeof value === 'string' && value ? [value] : []);
  }, [component.multiple, value]);

  const pick = (optValue: string) => {
    if (!editable) return;
    if (component.multiple) {
      const next = new Set(selectedSet);
      if (next.has(optValue)) next.delete(optValue);
      else next.add(optValue);
      onChange(component.id, [...next]);
    } else {
      onChange(component.id, optValue);
      if (component.instant && onInstantSubmit) onInstantSubmit(component.id, optValue);
    }
  };

  return (
    <div className="ui-field">
      <span className="ui-field-label">
        <span>{component.label}</span>
        {component.multiple && <span className="muted small">{g.multiSelectHint}</span>}
      </span>
      <div className="ui-choice-grid" role={component.multiple ? 'group' : 'radiogroup'} aria-label={component.label}>
        {component.options.map((o) => {
          const sel = selectedSet.has(o.value);
          return (
            <button
              key={o.value}
              type="button"
              role={component.multiple ? 'checkbox' : 'radio'}
              aria-checked={sel}
              className={`ui-choice-card${sel ? ' selected' : ''}`}
              disabled={!editable}
              onClick={() => pick(o.value)}
            >
              <div className="ui-choice-top">
                <span className="ui-choice-title">{o.label}</span>
                {o.recommended && <span className="ui-status-chip ok">{g.recommended}</span>}
                {o.tag && <span className="ui-badge">{o.tag}</span>}
              </div>
              {o.description && <p className="ui-choice-desc">{o.description}</p>}
            </button>
          );
        })}
      </div>
      {component.allowOther && editable && (
        <input
          className="ui-input"
          value={otherText}
          placeholder={g.otherPlaceholder}
          onChange={(e) => {
            const prevTrim = otherText.trim();
            const nextRaw = e.target.value;
            const nextTrim = nextRaw.trim();
            setOtherText(nextRaw);
            if (component.multiple) {
              const next = new Set(selectedSet);
              if (prevTrim) next.delete(prevTrim);
              if (nextTrim) next.add(nextTrim);
              onChange(component.id, [...next]);
            } else if (nextTrim) {
              onChange(component.id, nextTrim);
            } else if (value === prevTrim) {
              onChange(component.id, '');
            }
          }}
        />
      )}
    </div>
  );
}

function UiTabs({
  component,
  env,
  values,
  editable,
  onChange,
  onInstantSubmit,
  onPrefill,
  mentions,
  mediaBase,
  downloadBase,
  onPreview,
}: {
  component: Extract<UiComponent, { type: 'tabs' }>;
  env: ReadonlyMap<string, ExprValue>;
  values: Record<string, UiAnswerValue>;
  editable: boolean;
  onChange: (id: string, val: UiAnswerValue) => void;
  onInstantSubmit?: (id: string, val: UiAnswerValue) => void;
  onPrefill?: (text: string) => void;
  mentions: string[];
  mediaBase?: string;
  downloadBase?: string;
  onPreview?: (path: string) => void;
}) {
  const [active, setActive] = useState(() => component.defaultTab ?? component.tabs[0]?.id ?? '');
  const current = component.tabs.find((tb) => tb.id === active) ?? component.tabs[0];
  if (!current) return null;

  return (
    <div className="ui-field">
      <div className="ui-tabs-bar" role="tablist">
        {component.tabs.map((tb) => (
          <button
            key={tb.id}
            type="button"
            role="tab"
            className="ui-tab-btn"
            aria-selected={tb.id === current.id}
            onClick={() => setActive(tb.id)}
          >
            {tb.label}
            {tb.badge && <span className="ui-badge">{tb.badge}</span>}
          </button>
        ))}
      </div>
      <div className="ui-tab-panel" role="tabpanel">
        {current.components.map((child, idx) =>
          isUiVisible(child.visibleWhen, env) ? (
            <UiNode
              key={idx}
              component={child}
              env={env}
              values={values}
              editable={editable}
              onChange={onChange}
              onInstantSubmit={onInstantSubmit}
              onPrefill={onPrefill}
              mentions={mentions}
              mediaBase={mediaBase}
              downloadBase={downloadBase}
              onPreview={onPreview}
            />
          ) : null,
        )}
      </div>
    </div>
  );
}
