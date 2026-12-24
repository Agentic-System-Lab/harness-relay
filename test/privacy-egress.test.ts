/*
 * Private projects' one gate (docs/architecture.md, "Private projects"): every place the server starts a model run
 * (an agent CLI's runner, a lead draft, RLM's sub-model, a completion it asks itself) either goes through
 * `assertDestination()` or says, in an `// egress:` comment just above it, why no private chat's words can reach
 * it. A new run site without either fails here, so that it is looked at before it ships.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const SERVER = join(__dirname, '..', 'src', 'server');

/** What starts a model run. */
const RUN_SITES = [/\brunners\[[^\]]+\]!?\.run\(/, /\b(?:lead|review|agent|side)?[Rr]unner\.run\(/, /\bllmComplete\(/, /\baskThroughCli\(/];

/** How far above a run site its gate or its note may be. */
const LOOK_BACK = 30;

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : [],
  );
}

/** Each run site that is neither gated nor noted, as `file:line`. */
function ungated(): string[] {
  const out: string[] = [];
  for (const file of files(SERVER)) {
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      const code = line.replace(/\/\/.*$/, '');
      // A definition or a comment is not a run.
      if (/^\s*(\*|\/\/)/.test(line) || /\b(export\s+)?(async\s+)?function\s/.test(code)) return;
      if (!RUN_SITES.some((re) => re.test(code))) return;
      const above = lines.slice(Math.max(0, i - LOOK_BACK), i + 1).join('\n');
      if (/assertDestination\(/.test(above) || /\/\/ egress:/.test(above)) return;
      out.push(`${relative(SERVER, file)}:${i + 1}`);
    });
  }
  return out;
}

describe('private projects’ egress gate', () => {
  it('finds every model run the server starts behind the gate or with a note saying why it needs none', () => {
    expect(ungated()).toEqual([]);
  });

  it('finds the run sites it looks for', () => {
    // So that a rename of what starts a run cannot leave the check above with nothing to look at.
    const all = files(SERVER)
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n');
    for (const re of RUN_SITES) expect(re.test(all), String(re)).toBe(true);
  });
});
