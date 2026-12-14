/*
 * Community build web extension slots (SPLIT §5.3, §6.2).
 *
 * Commercial distributions override these slots at build time; community builds leave every slot
 * undefined so the UI renders no commercial panels or upgrade controls unless wired.
 */
import type { ComponentType } from 'react';

export interface WebExtensions {
  readonly app?: {
    readonly upgrade?: ComponentType<Record<string, unknown>>;
  };
  readonly settings?: {
    readonly features?: ComponentType<Record<string, unknown>>;
  };
  readonly sealed?: {
    readonly workspacePanel?: ComponentType<Record<string, unknown>>;
    readonly runtimeSettings?: ComponentType<Record<string, unknown>>;
  };
}

/** Community default: all commercial UI slots are empty/undefined. */
export const webExtensions: WebExtensions = Object.freeze({
  app: Object.freeze({}),
  settings: Object.freeze({}),
  sealed: Object.freeze({}),
});

/** True only when a commercial Pro web extension bundle actually registered sealed UI slots (false in community-core). */
export function hasSealedWebExtensions(): boolean {
  return Boolean(webExtensions.sealed?.workspacePanel || webExtensions.sealed?.runtimeSettings);
}
