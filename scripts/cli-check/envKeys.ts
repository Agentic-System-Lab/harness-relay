/**
 * The environment variables Pi reads a model provider's key from (or a sign-in), as its package lists them
 * (`@earendil-works/pi-ai/dist/env-api-keys.js`), for the probe (`probe.ts`): a new version's new provider
 * shows in its shape, and so does one the open agents' environment would keep (`INHERITED_BACKEND_VARS`).
 */
import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { findOnPath } from '../../src/server/executable';

const PI_ENV_KEYS = join('@earendil-works', 'pi-ai', 'dist', 'env-api-keys.js');

/**
 * Pi's list of them, found from its command: a bare name (`pi`, cli-check's default) on PATH first, then,
 * from where it leads (a link to its package's script, or npm's `.cmd` on Windows), in a `node_modules`
 * above it, within Pi's own package (as a global install puts it) before one hoisted.
 */
export function piEnvKeysFile(bin: string, env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): string | undefined {
  const command = isAbsolute(bin) || /[\\/]/.test(bin) ? bin : findOnPath(bin, env, platform);
  if (!command) return undefined;
  let dir: string;
  try {
    dir = dirname(realpathSync(command));
  } catch {
    return undefined;
  }
  for (;;) {
    // Pi's own copy first: another of the folder's packages may want a version of its own hoisted.
    const places = [
      join(dir, 'node_modules', '@earendil-works', 'pi-coding-agent', 'node_modules', PI_ENV_KEYS),
      join(dir, 'node_modules', PI_ENV_KEYS),
      ...(basename(dir) === 'node_modules' ? [join(dir, PI_ENV_KEYS)] : []),
    ];
    const found = places.find((f) => existsSync(f));
    if (found) return found;
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

/** The variables the list names: its strings in capitals (`"MINIMAX_API_KEY"`), once each, sorted. */
export function envKeysOf(source: string): string[] {
  return [...new Set((source.match(/"[A-Z][A-Z0-9_]*"/g) ?? []).map((s) => s.slice(1, -1)))].sort();
}

/**
 * The cloud's own credentials and settings, which every CLI keeps, the open agents too (`agentEnv.ts`,
 * `backends.ts`), for the cloud's tools: Amazon's (but Amazon Bedrock's API key), Google Cloud's project and
 * place, Cloudflare's key.
 */
export function cloudVar(name: string): boolean {
  if (name.startsWith('AWS_')) return name !== 'AWS_BEARER_TOKEN_BEDROCK';
  return ['GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_LOCATION', 'GCLOUD_PROJECT', 'CLOUDFLARE_API_KEY'].includes(name);
}

/** The variables of `names` an open agent's environment keeps (none of `lost`) that are not the cloud's. */
export function keptByOpenAgents(names: readonly string[], lost: readonly string[]): string[] {
  const gone = new Set(lost);
  return names.filter((name) => !gone.has(name) && !cloudVar(name));
}
