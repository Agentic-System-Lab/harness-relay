// The dialogs open on the page, the newest last. Only the top one takes keys (Escape closes it, Tab
// stays inside it), so a dialog opened over another never closes both; and a dialog that offers
// itself (a new version, src/web/update.ts) waits until none is open. No DOM: tested in Node.

const open: object[] = [];
/** Things under way that no dialog may open over, though they are no dialog (a voice recording). */
let held = 0;
const listeners = new Set<() => void>();

const changed = () => listeners.forEach((fn) => fn());

/** A dialog that opened: whether it is the top one, and its close (once). */
export function openDialog(): { isTop(): boolean; close(): void } {
  const token = {};
  open.push(token);
  changed();
  return {
    isTop: () => open[open.length - 1] === token,
    close: () => {
      const at = open.indexOf(token);
      if (at < 0) return;
      open.splice(at, 1);
      changed();
    },
  };
}

/** How many dialogs are open. */
export function dialogsOpen(): number {
  return open.length;
}

/** Told each time a dialog opens or closes; returns the unsubscribe. */
export function onDialogsChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Holds dialogs that offer themselves back while something is under way (a voice recording); returns its release (once). */
export function holdDialogs(): () => void {
  held++;
  changed();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    held--;
    changed();
  };
}

/** How many things hold dialogs back. */
export function dialogsHeld(): number {
  return held;
}

/**
 * How long something may load before the page shows that it does (design §8.8): nothing for a moment,
 * so a quick answer never flashes a loading line.
 */
export const SHOW_LOADING_MS = 300;

/** How long something may take before the page adds that it is still working on it (design §8.8). */
export const STILL_WORKING_MS = 10_000;

/**
 * What closing a dialog does: at once, or, when it would lose what the user typed (`dirty`), only once
 * they confirmed it (components/DiscardConfirm.tsx). Already asking, closing again keeps what was typed.
 */
export function closeStep(dirty: boolean, asking: boolean): 'close' | 'ask' | 'keep' {
  if (asking) return 'keep';
  return dirty ? 'ask' : 'close';
}
