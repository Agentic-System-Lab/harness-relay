/*
 * Pure client-side form logic for Settings → Advanced → Labs → Proactive assistant.
 */

import { DEFAULT_PROACTIVE_SETTINGS, PROACTIVE_LIMITS } from '../shared/proactive';
import type { ModelBackendsView, ProactiveDelivery, ProactiveMode, ProactiveSettings } from '../shared/types';

export interface ProactiveFormState {
  mode: ProactiveMode;
  observerModel: string;
  judgeModel: string;
  delivery: ProactiveDelivery;
  intervalSec: number;
  idleTimeoutSec: number;
  cooldownSec: number;
  hotkey: string;
  excludedAppsText: string;
  allowCloudVision: boolean;
  useDecisionModel: boolean;
  batterySaver: boolean;
}

export type ProactiveProblem = 'observerModel' | 'judgeModel' | 'cloudConsent' | 'interval' | 'cooldown';

export interface VisionModelChoice {
  id: string;
  label: string;
  local: boolean;
}

function isLocalEndpointUrl(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

/** Collects vision-capable / model-connection candidates from `ModelBackendsView`, local endpoints first. */
export function visionModelChoices(backends: ModelBackendsView | undefined): VisionModelChoice[] {
  if (!backends) return [];
  const out: VisionModelChoice[] = [];
  for (const ep of backends.endpoints) {
    const local = isLocalEndpointUrl(ep.baseUrl);
    for (const model of ep.models) {
      out.push({
        id: `${ep.id}/${model}`,
        label: `${ep.name || ep.id} / ${model}`,
        local,
      });
    }
  }
  const cloudDefaults: Array<{ key: 'openai' | 'anthropic' | 'xai'; label: string; models: string[] }> = [
    { key: 'openai', label: 'OpenAI', models: ['gpt-4.1-mini', 'gpt-4o-mini'] },
    { key: 'anthropic', label: 'Anthropic', models: ['claude-haiku-4-5', 'claude-sonnet-4-6'] },
    { key: 'xai', label: 'xAI', models: ['grok-2-vision-latest'] },
  ];
  for (const api of cloudDefaults) {
    if (!backends.apis.some((a) => a.id === api.key && Boolean(a.keyMasked))) continue;
    for (const model of api.models) {
      out.push({ id: `${api.key}/${model}`, label: `${api.label} / ${model}`, local: false });
    }
  }
  return out.sort((a, b) => Number(b.local) - Number(a.local) || a.label.localeCompare(b.label));
}

/** Whether `modelId` (`<backend>/<model>`) targets a non-loopback endpoint or hosted cloud API. */
export function isCloudModelId(modelId: string, backends: ModelBackendsView | undefined): boolean {
  const trimmed = modelId.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('cli:')) return true;
  const slash = trimmed.indexOf('/');
  if (slash <= 0) return true;
  const backend = trimmed.slice(0, slash);
  if (backend === 'openai' || backend === 'anthropic' || backend === 'xai') return true;
  const ep = backends?.endpoints.find((e) => e.id === backend);
  if (!ep) return true;
  return !isLocalEndpointUrl(ep.baseUrl);
}

export function proactiveFormFrom(saved: ProactiveSettings | undefined): ProactiveFormState {
  const s = { ...DEFAULT_PROACTIVE_SETTINGS, ...(saved ?? {}) };
  return {
    mode: s.mode,
    observerModel: s.observerModel ?? '',
    judgeModel: s.judgeModel ?? '',
    delivery: s.delivery,
    intervalSec: s.intervalSec,
    idleTimeoutSec: s.idleTimeoutSec,
    cooldownSec: s.cooldownSec,
    hotkey: s.hotkey,
    excludedAppsText: s.excludedApps.join(', '),
    allowCloudVision: s.allowCloudVision,
    useDecisionModel: s.useDecisionModel,
    batterySaver: s.batterySaver,
  };
}

function parseExcluded(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[,\n]/)
        .map((s) => s.trim().slice(0, PROACTIVE_LIMITS.excludedAppChars))
        .filter(Boolean),
    ),
  ].slice(0, PROACTIVE_LIMITS.excludedAppsMax);
}

export function proactiveDraft(
  form: ProactiveFormState,
  backends: ModelBackendsView | undefined,
): { settings?: ProactiveSettings; problem?: ProactiveProblem } {
  const excludedApps = parseExcluded(form.excludedAppsText);
  const observerModel = form.observerModel.trim();
  const judgeModel = form.judgeModel.trim();

  if (form.mode !== 'off') {
    if (!observerModel || !observerModel.includes('/') || observerModel.startsWith('cli:')) {
      return { problem: 'observerModel' };
    }
    if (judgeModel && (!judgeModel.includes('/') || judgeModel.startsWith('cli:'))) {
      return { problem: 'judgeModel' };
    }
    const cloudObserver = isCloudModelId(observerModel, backends);
    const cloudJudge = judgeModel ? isCloudModelId(judgeModel, backends) : false;
    if ((cloudObserver || cloudJudge) && !form.allowCloudVision) {
      return { problem: 'cloudConsent' };
    }
  }
  if (!Number.isFinite(form.intervalSec) || form.intervalSec < 15 || form.intervalSec > 300) {
    return { problem: 'interval' };
  }
  if (!Number.isFinite(form.cooldownSec) || form.cooldownSec < 60 || form.cooldownSec > PROACTIVE_LIMITS.maxCooldownSec) {
    return { problem: 'cooldown' };
  }

  return {
    settings: {
      mode: form.mode,
      ...(observerModel ? { observerModel } : {}),
      ...(judgeModel ? { judgeModel } : {}),
      delivery: form.delivery,
      intervalSec: Math.round(form.intervalSec),
      idleTimeoutSec: Math.max(60, Math.min(1800, Math.round(form.idleTimeoutSec || DEFAULT_PROACTIVE_SETTINGS.idleTimeoutSec))),
      cooldownSec: Math.round(form.cooldownSec),
      hotkey: form.hotkey.trim() || DEFAULT_PROACTIVE_SETTINGS.hotkey,
      excludedApps,
      allowCloudVision: form.allowCloudVision,
      useDecisionModel: form.useDecisionModel,
      batterySaver: form.batterySaver,
    },
  };
}

export function proactiveChanged(saved: ProactiveSettings | undefined, next: ProactiveSettings): boolean {
  const prev = { ...DEFAULT_PROACTIVE_SETTINGS, ...(saved ?? {}) };
  return (
    prev.mode !== next.mode ||
    (prev.observerModel ?? '') !== (next.observerModel ?? '') ||
    (prev.judgeModel ?? '') !== (next.judgeModel ?? '') ||
    prev.delivery !== next.delivery ||
    prev.intervalSec !== next.intervalSec ||
    prev.idleTimeoutSec !== next.idleTimeoutSec ||
    prev.cooldownSec !== next.cooldownSec ||
    prev.hotkey !== next.hotkey ||
    prev.excludedApps.join('\n') !== next.excludedApps.join('\n') ||
    prev.allowCloudVision !== next.allowCloudVision ||
    prev.useDecisionModel !== next.useDecisionModel ||
    prev.batterySaver !== next.batterySaver
  );
}
