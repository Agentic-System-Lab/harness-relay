import { useEffect, useRef } from 'react';
import { PROVIDERS, PROVIDER_LABEL, isBuiltinProvider, providerLabel, type Provider, type ProviderStatus } from '../../shared/types';
import { useT } from '../i18n';
import { providerColor } from '../util';

/**
 * A choice of CLI: one row of every CLI (plus any connected custom ACP harnesses), which scrolls sideways
 * where it does not fit (`.cli-picker`). The chosen one is scrolled into the row's view when it changes,
 * the row only, never the page.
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
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => revealChosen(row.current), [value]);
  const customIds = (customProviders ?? []).map((s) => s.provider);
  const all: Provider[] = [...PROVIDERS, ...customIds];
  return (
    <div ref={row} className="segmented cli-picker" role="radiogroup" aria-label={label}>
      {all.map((p) => {
        const displayName = isBuiltinProvider(p) ? PROVIDER_LABEL[p] : providerLabel(p, customProviders);
        const paused = Boolean(providers?.find((s) => s.provider === p)?.paused);
        const disabled = paused && value !== p;
        return (
          <button
            key={p}
            type="button"
            role="radio"
            aria-checked={value === p}
            disabled={disabled}
            title={paused ? t.team.pausedPickerHint(displayName) : undefined}
            className={`${value === p ? 'on' : ''}${paused ? ' paused' : ''}`.trim()}
            style={{ ['--accent' as string]: providerColor(p) }}
            onClick={() => {
              if (!disabled && value !== p) onPick(p);
            }}
          >
            {displayName}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Scrolls a row of choices sideways so that its chosen button is in view, with a little room beside it
 * (the CLI picker's, and the schedule form's kinds).
 */
export function revealChosen(row: HTMLElement | null): void {
  const on = row?.querySelector<HTMLElement>('button.on');
  if (!row || !on) return;
  const box = row.getBoundingClientRect();
  const button = on.getBoundingClientRect();
  if (button.left < box.left) row.scrollLeft -= box.left - button.left + 12;
  else if (button.right > box.right) row.scrollLeft += button.right - box.right + 12;
}
