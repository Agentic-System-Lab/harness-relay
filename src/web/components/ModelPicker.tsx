import { useState } from 'react';
import { effortsFor, isEffortAllowed, PROVIDER_LABEL, type ProviderModels } from '../../shared/types';
import { showsEndpointContextWarning } from '../backends';
import { useT } from '../i18n';

const CUSTOM = '__custom__';

interface Props {
  catalog?: ProviderModels;
  model: string;
  effort: string;
  onChange: (v: { model: string; effort: string }) => void;
  /** Text for the "inherit" option of each select, e.g. "預設（gpt-6.1-sol）". */
  inheritModelLabel: string;
  inheritEffortLabel: (model: string) => string;
  /**
   * Model effective when `model` is empty (defaults to `catalog?.defaultModel`).
   * Settings' account-default pickers pass `catalog?.cliDefaultModel ?? ''` so clearing the Relay
   * default does not treat the previously saved default as still active.
   */
  inheritedModel?: string;
}

/** Model + reasoning-effort selects driven by the models each CLI reports. */
export function ModelPicker({ catalog, model, effort, onChange, inheritModelLabel, inheritEffortLabel, inheritedModel }: Props) {
  const t = useT();
  const models = catalog?.models ?? [];
  // The CLI's own models, then those of the user's own endpoints (open agents and endpoint CLIs), apart.
  const own = models.filter((m) => !m.endpoint);
  const onEndpoints = models.filter((m) => m.endpoint);
  const endpointContextWarning = showsEndpointContextWarning(catalog, model, inheritedModel);
  const option = (m: (typeof models)[number]) => (
    <option key={m.id} value={m.id}>
      {(m.label && m.label !== m.id ? `${m.label} (${m.id})` : m.id) + (m.latest ? ` · ${t.models.latest}` : '')}
    </option>
  );
  const known = !model || models.some((m) => m.id === model);
  const [customMode, setCustomMode] = useState(!known);
  const custom = customMode || !known;

  const efforts = catalog ? effortsFor(catalog, model || catalog.defaultModel) : [];
  // Keep an effort the list doesn't know (e.g. set before the catalog loaded) selectable.
  const effortOptions = effort && !efforts.includes(effort) ? [...efforts, effort] : efforts;

  const pickModel = (value: string) => {
    if (value === CUSTOM) {
      setCustomMode(true);
      return;
    }
    setCustomMode(false);
    // Drop an effort the newly selected model does not support (including models with efforts: []).
    const targetModel = value || inheritedModel || catalog?.defaultModel;
    onChange({ model: value, effort: effort && catalog && !isEffortAllowed(catalog, targetModel, effort) ? '' : effort });
  };

  return (
    <div className="model-picker">
      <label className="field">
        <span>{t.models.model}</span>
        <select value={custom ? CUSTOM : model} onChange={(e) => pickModel(e.target.value)}>
          <option value="">{inheritModelLabel}</option>
          {own.map(option)}
          {onEndpoints.length > 0 && <optgroup label={t.models.endpointModels}>{onEndpoints.map(option)}</optgroup>}
          <option value={CUSTOM}>{t.models.custom}</option>
        </select>
        {custom && (
          <input
            value={model}
            placeholder={t.models.modelIdPlaceholder}
            autoFocus={customMode && !model}
            onChange={(e) => onChange({ model: e.target.value.trim(), effort })}
            spellCheck={false}
          />
        )}
      </label>
      <label className="field">
        <span>{t.models.effort}</span>
        <select value={effort} onChange={(e) => onChange({ model, effort: e.target.value })}>
          <option value="">{inheritEffortLabel(model)}</option>
          {effortOptions.map((e) => (
            <option key={e} value={e}>
              {t.effortLabel(e)}
            </option>
          ))}
        </select>
      </label>
      {endpointContextWarning && catalog && (
        <p className="warn-line model-picker-note" role="note">
          {t.models.endpointContextIgnored(PROVIDER_LABEL[catalog.provider])}
        </p>
      )}
    </div>
  );
}
