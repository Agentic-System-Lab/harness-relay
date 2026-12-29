import { canStartOpenDryRun, resolveDryRunModelChoice } from '../shared/openDryRun';
import type { ModelOption, ProviderModels, ProviderStatus } from '../shared/types';

/*
 * Pure UI helpers for the open-source coding agent dry-run connection test
 * (`SettingsPage.tsx` → `OpenAgentCard`).
 */

/** Sentinel `<select>` value when the user wants to type a custom `<backend>/<model>` ID. */
export const DRY_RUN_CUSTOM_VALUE = '__custom__';

/**
 * Whether the "Test connection" button is enabled on an open-agent card.
 * Delegates to the Bend-verified `canStartOpenDryRun` rule (pausing never blocks testing).
 */
export function dryRunButtonEnabled(status: ProviderStatus | undefined, running: boolean): boolean {
  return canStartOpenDryRun({
    installed: Boolean(status?.installed),
    tooOld: Boolean(status?.tooOld),
    hasBackend: status?.auth.loggedIn === true,
    running,
  });
}

/** Deduplicated list of selectable model options for the dry-run dropdown. */
export function dryRunModelOptions(catalog: ProviderModels | undefined, extraModel?: string): ModelOption[] {
  const seen = new Set<string>();
  const out: ModelOption[] = [];
  const push = (m: ModelOption) => {
    const id = m.id.trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push({ ...m, id });
  };
  const extra = extraModel?.trim();
  if (extra) {
    const match = catalog?.models.find((x) => x.id === extra);
    push(match ?? { id: extra });
  }
  for (const m of catalog?.models ?? []) push(m);
  return out;
}

/** Resolves the initial model ID shown in the dry-run picker when no manual override is selected. */
export function defaultDryRunModel(input: { cardModel?: string; savedDefault?: string; catalog?: ProviderModels }): string {
  return (
    resolveDryRunModelChoice({
      cardModel: input.cardModel,
      savedDefault: input.savedDefault,
      cliDefault: input.catalog?.cliDefaultModel,
      firstAvailable: input.catalog?.models[0]?.id,
    }) ?? ''
  );
}

/** Human-friendly latency formatting (`420 ms` or `1.4 s`). */
export function formatDryRunDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0 ms';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}
