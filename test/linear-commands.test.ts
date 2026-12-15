import { describe, expect, it } from 'vitest';
import { approvalKeys, exactLineRule } from '../src/server/approvals';
import { isPublishCommand, parseCommandLine, parseShellSyntax, unwrapShell, withoutHeredocBodies } from '../src/server/commands';
import { isReadOnlyCommand, shellMask } from '../src/server/readOnlyCommand';
import { opencodeWouldAsk, shellSegments } from '../src/server/agents/opencode';
import { KINDS, longOf, readsLinearly, textsOf, type Reader } from './linearTime';
import { stuck } from './timeouts';

/**
 * Every function the server runs on a command an agent asks to run, as the approvals, the publish checks and the
 * open agents' watch read it: with the two readings, `withoutHeredocBodies()`, `splitChain()`, `evaluationContext()`,
 * `hidesSubstitution()` and `skeletonLine()` within. Each reads any command in time in proportion to its length. Apart
 * from `test/linear-text.test.ts`, so that the two run at the same time.
 */
const READERS: [name: string, read: Reader][] = [
  ['unwrapShell', unwrapShell],
  ['withoutHeredocBodies', withoutHeredocBodies],
  ['parseCommandLine', parseCommandLine],
  ['parseShellSyntax', parseShellSyntax],
  ['isPublishCommand', isPublishCommand],
  ['shellMask', shellMask],
  ['isReadOnlyCommand', isReadOnlyCommand],
  ['exactLineRule', exactLineRule],
  ['approvalKeys', (t) => approvalKeys('command', t)],
  ['shellSegments', shellSegments],
  ['opencodeWouldAsk', (t) => opencodeWouldAsk(t)],
];

describe('a command an agent asks to run is read in linear time', () => {
  it('has the hostile texts the readers are tried on', () => {
    expect(textsOf(KINDS.line).length).toBeGreaterThan(300);
    expect(
      longOf(KINDS.line)
        .map(([what]) => what)
        .sort(),
    ).toEqual([...KINDS.line.many].sort());
  });

  it.each(READERS)('%s', (name, read) => readsLinearly(name, read, KINDS.line), stuck(60_000));
});
