import { useEffect, useState } from 'react';

/**
 * Whether `active` has been true for `ms` now (false again as soon as it is not): for what shows only
 * once something takes a while, a loading line after a moment and "still working" after ten seconds
 * (design §8.8, `SHOW_LOADING_MS` and `STILL_WORKING_MS` in src/web/dialogs.ts).
 */
export function useAfter(active: boolean, ms: number): boolean {
  const [past, setPast] = useState(false);
  useEffect(() => {
    setPast(false);
    if (!active) return;
    const timer = setTimeout(() => setPast(true), ms);
    return () => clearTimeout(timer);
  }, [active, ms]);
  return active && past;
}
