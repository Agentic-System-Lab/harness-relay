/**
 * Phase 3 Pilot Suite v0 Task Bank (`src/suite/tasks.ts`).
 *
 * Public `harness-relay` ships ONLY the 40 public tasks spanning all 8 scenarios
 * (50% software engineering / 50% zero-code professional domains):
 * - 8 scenarios x 2 `smoke` tasks  = 16 public `smoke` tasks
 * - 8 scenarios x 2 `dev` tasks    = 16 public `dev` tasks
 * - 8 scenarios x 1 `anchor` task  =  8 public `anchor` tasks (`visibility: 'public_anchor'`)
 *
 * The 48 private `frontier` tasks (8 scenarios x 6 tasks) are isolated in
 * `https://github.com/Agentic-System-Lab/harness-relay-pro` (`benchmark/private-suite/`)
 * and loaded on demand via `--private-suite <dir>` or `BENCH_PRIVATE_SUITE_DIR=<dir>`.
 */

import { loadPrivateSuiteBundle, missingPrivateSuiteMessage, resolvePrivateSuiteDir } from './privateSuite.ts';
import { buildAutomationTasks } from './scenarios/automationTasks.ts';
import { buildBizOpsTasks } from './scenarios/bizopsTasks.ts';
import { buildComplianceTasks } from './scenarios/complianceTasks.ts';
import { buildDebugTasks } from './scenarios/debugTasks.ts';
import { buildFinanceTasks } from './scenarios/financeTasks.ts';
import { buildImplTasks } from './scenarios/implTasks.ts';
import { buildLegalTasks } from './scenarios/legalTasks.ts';
import { buildRefactorReviewTasks } from './scenarios/refactorTasks.ts';
import { getDeterministicBaseHashes, type Phase3TaskSpec } from './taskBuilder.ts';

export { getDeterministicBaseHashes, type Phase3TaskSpec };

export interface PilotTaskLoadOptions {
  /** Explicit path to an external `bench-private-suite/1` directory (overrides `BENCH_PRIVATE_SUITE_DIR`) */
  privateSuiteDir?: string;
  /** When true, fail closed if no private `frontier` suite bundle is configured */
  requirePrivateFrontier?: boolean;
}

let cachedPublicTasks: Phase3TaskSpec[] | null = null;

/**
 * Return ONLY the 40 public tasks bundled in `harness-relay` (`16 smoke + 16 dev + 8 anchor`).
 * Guaranteed to contain zero private `frontier` tasks.
 */
export function getPublicPilotTasks(): Phase3TaskSpec[] {
  if (cachedPublicTasks) return cachedPublicTasks;

  const publicTasks = [
    ...buildImplTasks(),
    ...buildDebugTasks(),
    ...buildRefactorReviewTasks(),
    ...buildAutomationTasks(),
    ...buildLegalTasks(),
    ...buildFinanceTasks(),
    ...buildComplianceTasks(),
    ...buildBizOpsTasks(),
  ];

  const leakedFrontier = publicTasks.filter((spec) => spec.task.set === 'frontier');
  if (leakedFrontier.length > 0) {
    throw new Error(
      `Public task bank must not contain private frontier tasks (found: ${leakedFrontier.map((t) => t.task.task_id).join(', ')})`,
    );
  }

  cachedPublicTasks = publicTasks;
  return cachedPublicTasks;
}

/**
 * Return the public tasks plus, when `privateSuiteDir` (or `BENCH_PRIVATE_SUITE_DIR`) is configured,
 * the cryptographically verified private `frontier` tasks from that external bundle.
 */
export function getPhase3PilotTasks(options: PilotTaskLoadOptions = {}): Phase3TaskSpec[] {
  const publicTasks = getPublicPilotTasks();
  const privateDir = resolvePrivateSuiteDir(options.privateSuiteDir);

  if (!privateDir) {
    if (options.requirePrivateFrontier) {
      throw new Error(missingPrivateSuiteMessage('Private frontier suite required'));
    }
    return [...publicTasks];
  }

  const bundle = loadPrivateSuiteBundle(privateDir, { verifyBaseHashes: true });
  const publicIds = new Set(publicTasks.map((t) => t.task.task_id));
  for (const priv of bundle.tasks) {
    if (publicIds.has(priv.task.task_id)) {
      throw new Error(`Private suite task_id '${priv.task.task_id}' collides with a public task`);
    }
  }
  return [...publicTasks, ...bundle.tasks];
}

export function getPhase3TaskById(taskId: string, options: PilotTaskLoadOptions = {}): Phase3TaskSpec | undefined {
  return getPhase3PilotTasks(options).find((spec) => spec.task.task_id === taskId);
}
