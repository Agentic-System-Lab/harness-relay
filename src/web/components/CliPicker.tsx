import { memberCanBeAssigned } from '../../shared/memberPause';
import { PROVIDERS, PROVIDER_LABEL, isBuiltinProvider, providerLabel, type Provider, type ProviderStatus } from '../../shared/types';
import { useT } from '../i18n';
import { providerColor } from '../util';

/**
 * A choice of CLI: a native dropdown menu listing every built-in CLI plus any connected custom ACP
 * harnesses, used uniformly across all viewport sizes (mobile, tablet, desktop). Paused providers
 * remain visible in the list but cannot be newly selected unless already active.
 */
export function CliPicker({
  value,
  onPick,
  label,
  customProviders,
  providers,
}: {
  value: Provider;
  onPick: (p: Provider) => void;
  label: string;
  customProviders?: readonly ProviderStatus[];
  providers?: readonly ProviderStatus[];
}) {
  const t = useT();
  const customIds = (customProviders ?? []).map((s) => s.provider);
  const all: Provider[] = [...PROVIDERS, ...customIds];
  if (value && !all.includes(value)) all.push(value);
  return (
    <div className="cli-picker-wrap" style={{ ['--accent' as string]: providerColor(value) }}>
      <span className="cli-picker-dot" aria-hidden="true" />
      <select
        className="cli-picker"
        aria-label={label}
        value={value}
        onChange={(e) => {
          const next = e.target.value as Provider;
          const paused = Boolean(providers?.find((s) => s.provider === next)?.paused);
          if (next === value || !memberCanBeAssigned({ paused, alreadyOnSameProvider: false })) return;
          onPick(next);
        }}
      >
        {all.map((p) => {
          const displayName = isBuiltinProvider(p) ? PROVIDER_LABEL[p] : providerLabel(p, customProviders);
          const paused = Boolean(providers?.find((s) => s.provider === p)?.paused);
          const disabled = !memberCanBeAssigned({ paused, alreadyOnSameProvider: value === p });
          return (
            <option
              key={p}
              value={p}
              disabled={disabled}
              className={paused ? 'paused' : undefined}
              title={paused ? t.team.pausedPickerHint(displayName) : undefined}
            >
              {paused ? `${displayName} (${t.team.pausedBadge})` : displayName}
            </option>
          );
        })}
      </select>
    </div>
  );
}

/**
 * Scrolls a row of choices sideways so that its chosen button is in view, with a little room beside it
 * (the schedule form's kinds and team permission levels).
 */
export function revealChosen(row: HTMLElement | null): void {
  const on = row?.querySelector<HTMLElement>('button.on');
  if (!row || !on) return;
  const box = row.getBoundingClientRect();
  const button = on.getBoundingClientRect();
  if (button.left < box.left) row.scrollLeft -= box.left - button.left + 12;
  else if (button.right > box.right) row.scrollLeft += button.right - box.right + 12;
}
