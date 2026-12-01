import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SITE as CARDS_SITE } from '../scripts/social-cards';
import { VAPID_SUBJECT } from '../src/server/push';
import { SHARE_VIEWER_URL } from '../src/shared/share';
import { HARNESS_RELAY_URL } from '../src/web/share';
import { SITE } from './site-pages';
import { pagesWorkflow } from './workflow-steps';

// The website's address (docs/developer-guide.md, "Website" → "Domain"): the site is at the root of a domain of its
// own, and everything that names it names that one. It moved there from a project page on github.io, whose every
// address GitHub sends on to the same path here; only what tells of that move still names the old address.

const ROOT = fileURLToPath(new URL('..', import.meta.url));
/** The address the site had before, put together so that this file does not name it itself. */
const OLD = ['agentic-system-lab.github.io', 'harness-relay'].join('/');
/** The files that tell of the old address: the developer guide's "Domain" paragraph and Search Console's old
 * property; the end-to-end fixture of a page shared before, whose link to the site old gists still have; and a use
 * case's share kept before the move, which reads as the same page on the viewer now. */
const TELLS_OF_IT = ['docs/developer-guide.md', 'docs/developer-guide.zh-TW.md', 'e2e/specs/share.spec.ts', 'test/use-cases.test.ts'];
const TEXT = /\.(ts|tsx|js|cjs|mjs|json|jsonl|html|css|md|txt|xml|ya?ml|toml|sh|svg)$/;

describe("the site's address", () => {
  it("is a domain's root, over https", () => {
    const url = new URL(SITE);
    expect(url.protocol).toBe('https:');
    expect(url.pathname).toBe('/');
    expect(url.href).toBe(SITE);
  });

  it('is the one the Pages workflow deploys to, the app links to and the social cards are named at', () => {
    expect(/^ {2}SITE: (\S+)$/m.exec(pagesWorkflow())?.[1]).toBe(SITE);
    expect(SHARE_VIEWER_URL).toBe(`${SITE}share/`);
    expect(HARNESS_RELAY_URL).toBe(SITE);
    expect(VAPID_SUBJECT).toBe(SITE);
    expect(CARDS_SITE).toBe(SITE);
  });

  it('is the only one the repository names: the old one is only in what tells of the move', () => {
    const files = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
      .split('\0')
      .filter((file) => TEXT.test(file));
    expect(files.length).toBeGreaterThan(500);
    const naming = files.filter((file) => readFileSync(join(ROOT, file), 'utf8').includes(OLD));
    expect(naming.sort()).toEqual([...TELLS_OF_IT].sort());
  });
});
