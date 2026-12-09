/*
 * How many attempts a member's turn makes when every one of them fails with the same kind of error, before anything
 * is said, on a session it resumed, another model always left to move to: `Orchestrator.turn()`'s loop told in
 * `turnRecovery.ts`'s own steps. `test/orchestrator-recovery.test.ts` checks `turn()` against it, and
 * `test/bend-verify.test.ts` checks Bend's model of the loop against it.
 */
import { freshSessionRetry, recoveryStep, type RunErrorKind } from '../src/server/turnRecovery';

export function attemptsOf(kind: RunErrorKind, retryLimit: number, switchLimit: number): number {
  let retries = 0;
  let switches = 0;
  // The first attempt resumes the session of an earlier turn; a fresh one replaces it, once a turn.
  let resumed = true;
  let already = false;
  // A retry failed in the session it runs in now (`turn()`'s `sessionRetried`).
  let sessionRetried = false;
  let attempts = 1;
  for (;;) {
    if (freshSessionRetry(kind, resumed, false, already)) {
      already = true;
      resumed = false;
      attempts++;
      continue;
    }
    const step = recoveryStep({
      kind,
      aborted: false,
      said: false,
      canContinue: true,
      retries,
      retryLimit,
      switches,
      switchLimit,
      hasFallback: true,
    });
    if (step === 'fail') return attempts;
    if (step === 'retry') {
      if (freshSessionRetry(kind, resumed, false, already, sessionRetried)) {
        already = true;
        resumed = false;
        sessionRetried = false;
      } else if (resumed) sessionRetried = true;
      retries++;
    } else switches++;
    attempts++;
  }
}
