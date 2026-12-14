/*
 * Community build extension entrypoint (SPLIT §5.3).
 *
 * Community builds contain no commercial modules: `registerCommercialModules` is a no-op, leaving
 * the registry empty so every commercial capability resolves to `{ status: 'absent' }`.
 */
import type { CommercialModuleRegistry } from './contracts';

export function registerCommercialModules(_registry: CommercialModuleRegistry): void {
  // No commercial modules in community builds.
}
