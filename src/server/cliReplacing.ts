import type { Provider } from '../shared/types';

/*
 * The CLIs whose program Harness Relay is replacing in their folder (an update from Settings, or a switch
 * to the copy kept to go back to: `src/server/cliInstall.ts`), by the program in use: while it is moved
 * aside and installed again, no run starts on it (`newEnoughOnly()` in `src/server/agents/index.ts`), which
 * would find no program, or half of one. A module of its own, so that the runners need not import the
 * installer. Only that program: a CLI the user pointed at another one runs as usual.
 */
const replacing = new Map<Provider, string>();

/** The CLI's program `bin` is being replaced (`bin` given), or no longer is (none). */
export function replacingProgram(p: Provider, bin?: string): void {
  if (bin) replacing.set(p, bin);
  else replacing.delete(p);
}

/** Whether `bin`, the CLI's program a run would start, is being replaced. */
export function beingReplaced(p: Provider, bin: string): boolean {
  return replacing.get(p) === bin;
}
