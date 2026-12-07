/**
 * Secrets blanked (`src/server/redact.ts`): the key formats, the looser rules for what a model reads for
 * the gist, exact values, which values count as secrets in a `.env` file or an environment; and the values a
 * project's thread knows are secret (`src/server/projectSecrets.ts`): its folders' `.env` files, read safely.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { envFilesIn, knownSecrets } from '../src/server/projectSecrets';
import { redactKeyFormats, redactSecrets, redactValues, secretsInEnv, secretsInEnvFile, strongSecret } from '../src/server/redact';

// Made-up keys in their makers' formats, put together here so that no scanner takes them for real ones.
const OPENAI = ['sk', 'proj', 'A1b2C3d4E5f6G7h8I9j0'].join('-');
const GITHUB = ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2'].join('_');

describe('blanking by look', () => {
  it('blanks keys in their makers’ formats, private keys and bearer tokens, and counts them', () => {
    const key = ['-----BEGIN OPENSSH PRIVATE KEY-----', 'abc', '-----END OPENSSH PRIVATE KEY-----'].join('\n');
    const r = redactKeyFormats(`${OPENAI} and ${GITHUB}\n${key}\nAuthorization: Bearer ${'t'.repeat(20)}`);
    expect(r.text).toBe('[redacted] and [redacted]\n[redacted]\nAuthorization: Bearer [redacted]');
    expect(r.hidden).toBe(4);
  });

  it('leaves a password made up for a test, and a URL’s, which only the looser rules blank', () => {
    const text = 'password: test123 and postgres://postgres:postgres@localhost/app';
    expect(redactKeyFormats(text)).toEqual({ text, hidden: 0 });
    expect(redactSecrets(text)).toBe('password: [redacted] and postgres://postgres:[redacted]@localhost/app');
  });

  it('blanks exact values wherever they are, the longest first, and counts each', () => {
    expect(redactValues('a hunter2secret, hunter2secret-long and hunter2', ['hunter2secret', 'hunter2secret-long', ''])).toEqual({
      text: 'a [redacted], [redacted] and hunter2',
      hidden: 2,
    });
    expect(redactValues('nothing', ['other1'])).toEqual({ text: 'nothing', hidden: 0 });
  });
});

describe('which values are secrets', () => {
  it('needs at least 8 characters of two kinds, or 16: never postgres, changeme, true or a port', () => {
    for (const v of ['postgres', 'changeme', 'true', '5432', 'abc123']) expect(strongSecret(v)).toBe(false);
    for (const v of ['hunter2secret', 'Passw0rd', 'abcdefghijklmnop']) expect(strongSecret(v)).toBe(true);
  });

  it('reads a .env file: secret names’ values, URLs’ passwords, with export, quotes and comments', () => {
    const file = [
      '# comment',
      'export API_KEY="Ab12cd34Ef56"',
      "DB_PASSWORD='postgres'",
      'DATABASE_URL=postgres://app:Xy9secretPw@db:5432/app # the database',
      'PORT=3000',
      'APP_NAME=my-long-app-name',
      'SESSION_SECRET=s3cr3t-value-here',
    ].join('\n');
    expect(secretsInEnvFile(file)).toEqual(['Ab12cd34Ef56', 'Xy9secretPw', 's3cr3t-value-here']);
  });

  it('reads an environment the same way', () => {
    expect(secretsInEnv({ OPENAI_API_KEY: OPENAI, HOME: '/Users/me/projects', MY_TOKEN: 'short', PATH: '/usr/bin:/bin' })).toEqual([
      OPENAI,
    ]);
  });
});

describe('what a project’s thread knows is secret', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'relay-secrets-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('reads the .env files of its folders at any depth, hidden folders too, never templates, links or package folders', async () => {
    writeFileSync(join(dir, '.env'), 'API_TOKEN=top-level-Token1\n');
    writeFileSync(join(dir, '.env.local'), 'SECRET_KEY=local-Secret22\n');
    writeFileSync(join(dir, '.env.example'), 'API_TOKEN=example-Token3\n');
    writeFileSync(join(dir, '.env.test'), 'API_TOKEN=test-Token44\n');
    mkdirSync(join(dir, 'apps'));
    mkdirSync(join(dir, 'apps', 'web'));
    writeFileSync(join(dir, 'apps', 'web', '.env'), 'API_TOKEN=deeper-Token5\n');
    mkdirSync(join(dir, 'api'));
    writeFileSync(join(dir, 'api', '.env'), 'API_TOKEN=package-Token6\n');
    mkdirSync(join(dir, 'node_modules'));
    writeFileSync(join(dir, 'node_modules', '.env'), 'API_TOKEN=module-Token7\n');
    mkdirSync(join(dir, '.hidden'));
    writeFileSync(join(dir, '.hidden', '.env'), 'API_TOKEN=hidden-Token8\n');
    const outside = mkdtempSync(join(tmpdir(), 'relay-secrets-out-'));
    try {
      writeFileSync(join(outside, 'target'), 'API_TOKEN=linked-Token9\n');
      try {
        symlinkSync(join(outside, 'target'), join(dir, '.env.production'));
      } catch {
        // No links here (Windows without the right): nothing to check.
      }
      expect((await envFilesIn([dir])).map((f) => f.slice(dir.length + 1).replace(/\\/g, '/')).sort()).toEqual([
        '.env',
        '.env.local',
        '.hidden/.env',
        'api/.env',
        'apps/web/.env',
      ]);
      expect((await knownSecrets({ folders: [dir], env: { GH_TOKEN: GITHUB }, saved: ['saved-value', 'abc'] })).sort()).toEqual(
        [GITHUB, 'deeper-Token5', 'hidden-Token8', 'local-Secret22', 'package-Token6', 'saved-value', 'top-level-Token1'].sort(),
      );
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('reads every .env file of a large project, past the 40 it once stopped at, a few at a time', async () => {
    // 300 services, each with its own: more than the files a process may have open at once on macOS (256).
    for (let i = 0; i < 300; i++) {
      mkdirSync(join(dir, 'services', `s${i}`, 'config'), { recursive: true });
      writeFileSync(join(dir, 'services', `s${i}`, 'config', '.env'), `API_TOKEN=service-${i}-Token\n`);
    }
    const known = await knownSecrets({ folders: [dir], env: {}, saved: [] });
    expect(known).toHaveLength(300);
    expect(known).toEqual(expect.arrayContaining(['service-0-Token', 'service-299-Token']));
  });

  it('knows nothing of a folder that is not there', async () => {
    expect(await knownSecrets({ folders: [join(dir, 'missing')], env: {}, saved: [] })).toEqual([]);
  });
});
