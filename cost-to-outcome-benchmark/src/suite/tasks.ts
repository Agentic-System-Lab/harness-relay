/**
 * Phase 3 Full Pilot Suite v0 Task Bank (`src/suite/tasks.ts`).
 *
 * Full 88-task runnable Pilot Suite v0 spanning ALL 8 scenarios (50% software engineering /
 * 50% zero-code professional domains), matching `docs/phase3-suite-decisions.md`:
 * - 8 scenarios x 6 `frontier` tasks = 48 runnable `frontier` tasks (24 engineering + 24 professional)
 * - 8 scenarios x 2 `smoke` tasks    = 16 runnable `smoke` tasks (8 engineering + 8 professional)
 * - 8 scenarios x 2 `dev` tasks      = 16 runnable `dev` tasks (8 engineering + 8 professional)
 * - 8 scenarios x 1 `anchor` task    =  8 runnable `anchor` tasks (4 engineering + 4 professional;
 *   `source: 'public_anchor:...'`, `visibility: 'public_anchor'`, strictly <= 8 total & <= 1/scenario)
 * - Total = 88 concrete, runnable tasks with 88 distinct `task_family_id`s!
 */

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

let cachedTasks: Phase3TaskSpec[] | null = null;

export function getPhase3PilotTasks(): Phase3TaskSpec[] {
  if (cachedTasks) return cachedTasks;

  cachedTasks = [
    ...buildImplTasks(),
    ...buildDebugTasks(),
    ...buildRefactorReviewTasks(),
    ...buildAutomationTasks(),
    ...buildLegalTasks(),
    ...buildFinanceTasks(),
    ...buildComplianceTasks(),
    ...buildBizOpsTasks(),
  ];

  return cachedTasks;
}

export function getPhase3TaskById(taskId: string): Phase3TaskSpec | undefined {
  return getPhase3PilotTasks().find((spec) => spec.task.task_id === taskId);
}
