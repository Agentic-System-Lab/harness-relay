import {
  API_BACKENDS,
  DECISION_GATES,
  DECISION_MODEL_PRESETS,
  DEFAULT_DECISION_CONFIDENCE,
  accountUsable,
  catalogFor,
  cliSubModelId,
  parseBackendModel,
  parseCliSubModel,
  SUB_MODEL_CLIS,
  type DecisionBackend,
  type DecisionGate,
  type DecisionModelSettings,
  type DecisionModelView,
  type DecisionPresetId,
  type HostCopilotMode,
  type HostCopilotSettings,
  type LabMode,
  type LabSettings,
  type LabsView,
  type ModelBackendsView,
  type ProviderModels,
  type ProviderStatus,
  type SubModelCli,
} from '../shared/types';

/*
 * Settings → Advanced → Labs (`components/LabsSettings.tsx`): its pure logic. One mode at a time (`LAB_MODES`); RLM
 * needs a sub-model on a model connection set up now, or one of the accounts of a CLI it can be asked
 * through (`SUB_MODEL_CLIS`), which the server checks again (`validLabs()`).
 */

/** Where RLM's sub-model is asked: a model connection, or a CLI as one of its accounts (`''`: the default one). */
export type LabSource = { kind: 'connection' } | { kind: 'cli'; provider: SubModelCli; account: string };

/** A source as the source box's value: `connection`, or `cli:<provider>:<account>`. */
export const labSourceKey = (s: LabSource): string => (s.kind === 'connection' ? 'connection' : `cli:${s.provider}:${s.account}`);

/** The source a key names (`labSourceKey`); a model connection for any other. */
export function labSourceOf(key: string): LabSource {
  const m = /^cli:([a-z]+):([a-z0-9]*)$/.exec(key);
  return m && (SUB_MODEL_CLIS as readonly string[]).includes(m[1]!)
    ? { kind: 'cli', provider: m[1] as SubModelCli, account: m[2]! }
    : { kind: 'connection' };
}

/** A saved sub-model as the form shows it: its source, and the model typed for it (through a CLI: empty for the account's default). */
export function labChoice(rlmModel: string | undefined): { source: LabSource; model: string } {
  const cli = rlmModel ? parseCliSubModel(rlmModel) : undefined;
  if (cli) return { source: { kind: 'cli', provider: cli.provider, account: cli.account }, model: cli.model ?? '' };
  return { source: { kind: 'connection' }, model: rlmModel ?? '' };
}

/** One account of a CLI the sub-model can be asked through, as the source box lists it. */
export interface LabCliAccount {
  provider: SubModelCli;
  /** Empty: the default account. */
  account: string;
  /** The name the user gave it; empty = none. */
  label: string;
  /** Signed in (or it could not be told), or with an API key. */
  usable: boolean;
}

/** The accounts of the installed CLIs the sub-model can be asked through, in `SUB_MODEL_CLIS` order, each CLI's default account first. */
export function labCliAccounts(providers: readonly ProviderStatus[]): LabCliAccount[] {
  return SUB_MODEL_CLIS.flatMap((p) => {
    const status = providers.find((s) => s.provider === p);
    if (!status?.installed) return [];
    return status.accounts.map((a) => ({ provider: p, account: a.id, label: a.label, usable: accountUsable(a) }));
  });
}

/** What the model box suggests through a CLI: that account's models (not those of the user's own endpoints, which a model connection asks directly). */
export function labCliModels(catalog: readonly ProviderModels[], source: LabSource): string[] {
  if (source.kind !== 'cli') return [];
  return (catalogFor(catalog, source.provider, source.account || undefined)?.models ?? []).filter((m) => !m.endpoint).map((m) => m.id);
}

/** The model connections a sub-model can be on now: the API backends with a key, and the endpoints (by id). */
export function labConnections(b: ModelBackendsView | undefined): string[] {
  if (!b) return [];
  return [...b.apis.filter((a) => a.keyMasked).map((a) => a.id), ...b.endpoints.map((e) => e.id)];
}

/** What the sub-model box suggests: each endpoint's models as `<id>/<model>`, then `<api>/` for each API backend with a key. */
export function labModelSuggestions(b: ModelBackendsView | undefined): string[] {
  if (!b) return [];
  return [
    ...b.endpoints.flatMap((e) => e.models.map((m) => `${e.id}/${m}`)),
    ...API_BACKENDS.filter((id) => b.apis.some((a) => a.id === id && a.keyMasked)).map((id) => `${id}/`),
  ];
}

/** Why a draft cannot be saved yet: no model as `<backend>/<model>`, its connection not set up, or a connection's model for a CLI source. */
export type LabProblem = 'model' | 'connection' | 'cliModel';

/**
 * Whether a CLI source is an account the source box no longer lists (its CLI not found now, or the
 * account removed): kept as an option of its own, so that Save does not change it unseen.
 */
export function labMissingAccount(source: LabSource, accounts: readonly LabCliAccount[]): boolean {
  return source.kind === 'cli' && !accounts.some((a) => a.provider === source.provider && a.account === source.account);
}

/**
 * What Save sends for `mode` (and, for RLM, the model typed from its source), or why it cannot yet: on a
 * model connection, no model as `<backend>/<model>`, or one whose connection is not set up
 * (`connections`). Through a CLI any model, or none (the account's default), will do.
 */
export function labDraft(
  mode: LabMode,
  model: string,
  connections: readonly string[],
  source: LabSource = { kind: 'connection' },
): { settings?: LabSettings; problem?: LabProblem } {
  if (mode !== 'rlm') return { settings: { mode } };
  if (source.kind === 'cli') {
    const typed = model.trim().replace(/\s+/g, '');
    // One of the user's endpoints' models (or an API backend's) would go to the CLI's maker: not here.
    if (typed && parseBackendModel(typed)) return { problem: 'cliModel' };
    return {
      settings: {
        mode: 'rlm',
        rlmModel: cliSubModelId({ provider: source.provider, account: source.account, ...(typed ? { model: typed } : {}) }),
      },
    };
  }
  const id = model.trim();
  const parsed = id ? parseBackendModel(id) : undefined;
  if (!parsed) return { problem: 'model' };
  if (!connections.includes(parsed.backend)) return { problem: 'connection' };
  return { settings: { mode: 'rlm', rlmModel: id } };
}

/** Whether a draft differs from what is on now (a setting from the environment counts as not saved: saving keeps it here). */
export function labChanged(view: LabsView | undefined, draft: LabSettings): boolean {
  if (!view) return false;
  if (view.source === 'env') return true;
  return view.mode !== draft.mode || (draft.mode === 'rlm' && view.rlmModel !== draft.rlmModel);
}

/** The environment variable a setting from the environment came from. */
export const labEnvName = (view: LabsView): string => (view.mode === 'rlm' ? 'RELAY_RLM' : 'RELAY_RUN_CODE');

export interface DecisionFormState {
  backend: DecisionBackend;
  presetId: DecisionPresetId | 'custom';
  url: string;
  systemoneModel: string;
  apiKey: string;
  clearApiKey: boolean;
  minConfidence: number;
  gates: Record<DecisionGate, boolean>;
}

export type DecisionProblem = 'url' | 'confidence';

export function decisionFormFrom(
  view: DecisionModelView | undefined,
  recommendedPresetId: DecisionPresetId = 'laya-auto',
): DecisionFormState {
  const gates = Object.fromEntries(DECISION_GATES.map((g) => [g, view?.gates?.[g] !== false])) as Record<DecisionGate, boolean>;
  const fallbackPreset = DECISION_MODEL_PRESETS.find((p) => p.id === recommendedPresetId) ?? DECISION_MODEL_PRESETS[0];
  return {
    backend: view?.backend ?? 'off',
    presetId: view?.presetId ?? (view?.url ? 'custom' : fallbackPreset.id),
    url: view?.url ?? '',
    systemoneModel: view?.systemoneModel ?? (view?.url ? '' : fallbackPreset.repo),
    apiKey: '',
    clearApiKey: false,
    minConfidence: view?.minConfidence ?? DEFAULT_DECISION_CONFIDENCE,
    gates,
  };
}

export function decisionDraft(form: DecisionFormState): { settings?: DecisionModelSettings; problem?: DecisionProblem } {
  if (form.backend === 'off') return { settings: { backend: 'off' } };
  if (!Number.isFinite(form.minConfidence) || form.minConfidence < 0.5 || form.minConfidence > 0.99) {
    return { problem: 'confidence' };
  }
  const minConfidence = Math.round(form.minConfidence * 100) / 100;
  const gates: Partial<Record<DecisionGate, boolean>> = {};
  for (const g of DECISION_GATES) gates[g] = Boolean(form.gates[g]);

  const url = form.url.trim();
  if (!url || !/^https?:\/\/\S+$/i.test(url)) return { problem: 'url' };
  const systemoneModel = form.systemoneModel.trim();
  const apiKey = form.clearApiKey ? '' : form.apiKey.trim() || undefined;
  return {
    settings: {
      backend: 'systemone',
      presetId: form.presetId,
      url: url.replace(/\/+$/, ''),
      ...(systemoneModel ? { systemoneModel } : {}),
      ...(apiKey !== undefined ? { apiKey } : {}),
      minConfidence,
      gates,
    },
  };
}

export function decisionChanged(view: DecisionModelView | undefined, next: DecisionModelSettings): boolean {
  const prevBackend = view?.backend ?? 'off';
  if (prevBackend !== next.backend) return true;
  if (next.backend === 'off') return false;
  if ((view?.minConfidence ?? DEFAULT_DECISION_CONFIDENCE) !== (next.minConfidence ?? DEFAULT_DECISION_CONFIDENCE)) return true;
  for (const g of DECISION_GATES) {
    if ((view?.gates?.[g] !== false) !== (next.gates?.[g] !== false)) return true;
  }
  if ((view?.presetId ?? 'custom') !== (next.presetId ?? 'custom')) return true;
  if ((view?.url ?? '') !== (next.url ?? '')) return true;
  if ((view?.systemoneModel ?? '') !== (next.systemoneModel ?? '')) return true;
  if (next.apiKey !== undefined) return true;
  return false;
}

export interface HostCopilotFormState {
  mode: HostCopilotMode;
  groundingModel: string;
  showOverlay: boolean;
  maxActionsPerMinute: number;
}

export type HostCopilotProblem = 'model' | 'connection' | 'apm';

export function hostCopilotFormFrom(view: HostCopilotSettings | undefined): HostCopilotFormState {
  return {
    mode: view?.mode ?? 'off',
    groundingModel: view?.groundingModel ?? '',
    showOverlay: view?.showOverlay !== false,
    maxActionsPerMinute: view?.maxActionsPerMinute ?? 30,
  };
}

export function hostCopilotDraft(
  form: HostCopilotFormState,
  connections: readonly string[],
): { settings?: HostCopilotSettings; problem?: HostCopilotProblem } {
  const apm = Math.round(form.maxActionsPerMinute);
  if (!Number.isFinite(apm) || apm < 5 || apm > 120) return { problem: 'apm' };
  const rawModel = form.groundingModel.trim();
  if (rawModel) {
    const parsed = parseBackendModel(rawModel);
    if (!parsed) return { problem: 'model' };
    if (!connections.includes(parsed.backend)) return { problem: 'connection' };
  }
  return {
    settings: {
      mode: form.mode,
      ...(rawModel ? { groundingModel: rawModel } : {}),
      showOverlay: form.showOverlay,
      maxActionsPerMinute: apm,
    },
  };
}

export function hostCopilotChanged(view: HostCopilotSettings | undefined, next: HostCopilotSettings): boolean {
  if ((view?.mode ?? 'off') !== next.mode) return true;
  if ((view?.groundingModel ?? '') !== (next.groundingModel ?? '')) return true;
  if ((view?.showOverlay !== false) !== (next.showOverlay !== false)) return true;
  if ((view?.maxActionsPerMinute ?? 30) !== (next.maxActionsPerMinute ?? 30)) return true;
  return false;
}
