import type { ProjectLink, ProjectsMapNode } from '../shared/types';

/*
 * Pure layout & filtering logic for the Phase 3 Global Cross-Project Map (`ProjectsMapView.tsx`).
 * Tested directly in Vitest without a DOM.
 */

export type ProjectsMapFilter = 'all' | 'linked';

/** Returns the set of project IDs that participate in at least one project link. */
export function linkedProjectIds(links: readonly Pick<ProjectLink, 'fromGroupId' | 'toGroupId'>[]): Set<string> {
  const ids = new Set<string>();
  for (const l of links) {
    ids.add(l.fromGroupId);
    ids.add(l.toGroupId);
  }
  return ids;
}

/** Filters map nodes by `'all'` or `'linked'`. */
export function filterProjectsMapNodes(
  projects: readonly ProjectsMapNode[],
  links: readonly Pick<ProjectLink, 'fromGroupId' | 'toGroupId'>[],
  filter: ProjectsMapFilter,
): ProjectsMapNode[] {
  if (filter === 'all') return [...projects];
  const linked = linkedProjectIds(links);
  return projects.filter((p) => linked.has(p.id));
}

/**
 * Organizes projects into left-to-right dependency columns:
 * - Upstream dependencies (`depends-on` targets) appear to the left of downstream dependents.
 * - Ties and non-dependent projects preserve creation order cleanly across columns.
 */
export function projectsMapLayers(
  projects: readonly ProjectsMapNode[],
  links: readonly Pick<ProjectLink, 'fromGroupId' | 'toGroupId' | 'relation'>[],
): ProjectsMapNode[][] {
  if (!projects.length) return [];
  const byId = new Map(projects.map((p) => [p.id, p]));
  // `from` depends on `to` => `to` is upstream (left), `from` is downstream (right).
  const upstream = new Map<string, string[]>();
  for (const p of projects) upstream.set(p.id, []);
  for (const l of links) {
    if (l.relation !== 'depends-on') continue;
    if (!byId.has(l.fromGroupId) || !byId.has(l.toGroupId)) continue;
    upstream.get(l.fromGroupId)!.push(l.toGroupId);
  }
  const depth = new Map<string, number>();
  const visiting = new Set<string>();
  const compute = (id: string): number => {
    const cached = depth.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    let maxUp = -1;
    for (const u of upstream.get(id) ?? []) {
      maxUp = Math.max(maxUp, compute(u));
    }
    visiting.delete(id);
    const d = maxUp + 1;
    depth.set(id, d);
    return d;
  };
  for (const p of projects) compute(p.id);

  const layers = new Map<number, ProjectsMapNode[]>();
  for (const p of projects) {
    const d = depth.get(p.id) ?? 0;
    const list = layers.get(d) ?? [];
    list.push(p);
    layers.set(d, list);
  }
  return [...layers.entries()].sort((a, b) => a[0] - b[0]).map(([, list]) => list);
}
