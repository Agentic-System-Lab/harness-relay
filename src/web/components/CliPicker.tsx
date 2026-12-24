import { useEffect, useRef } from 'react';
import { PROVIDERS, PROVIDER_LABEL, isBuiltinProvider, providerLabel, type Provider, type ProviderStatus } from '../../shared/types';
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
  choices,
  customProviders,
}: {
  value: Provider;
  onPick: (p: Provider) => void;
  label: string;
  /** The CLIs offered (a private project's chat: the open agents alone). */
  choices?: readonly Provider[];
  customProviders?: readonly ProviderStatus[];
}) {
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => revealChosen(row.current), [value]);
  const customIds = (customProviders ?? []).map((s) => s.provider);
  const all: Provider[] = choices ? [...choices] : [...PROVIDERS, ...customIds];
  return (
    <div ref={row} className="segmented cli-picker" role="radiogroup" aria-label={label}>
      {all.map((p) => (
        <button
          key={p}
          type="button"
          role="radio"
          aria-checked={value === p}
          className={value === p ? 'on' : ''}
          style={{ ['--accent' as string]: providerColor(p) }}
          onClick={() => {
            if (value !== p) onPick(p);
          }}
        >
          {isBuiltinProvider(p) ? PROVIDER_LABEL[p] : providerLabel(p, customProviders)}
        </button>
      ))}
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
