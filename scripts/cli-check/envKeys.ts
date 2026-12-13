/**
 * The environment variables Pi reads a model provider's key from (or a sign-in), as its package lists them
 * (`@earendil-works/pi-ai/dist/env-api-keys.js`), for the probe (`probe.ts`): a new version's new provider
 * shows in its shape, and so does one the open agents' environment would keep (`INHERITED_BACKEND_VARS`).
 */
import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const PI_ENV_KEYS = join('@earendil-works', 'pi-ai', 'dist', 'env-api-keys.js');

/** Pi's list of them, found from its command (`pi`, a link to its package's script): in a `node_modules` above it. */
export function piEnvKeysFile(bin: string): string | undefined {
  let dir: string;
  try {
    dir = dirname(realpathSync(bin));
  } catch {
    return undefined;
  }
  for (;;) {
    const places = [join(dir, 'node_modules', PI_ENV_KEYS), ...(basename(dir) === 'node_modules' ? [join(dir, PI_ENV_KEYS)] : [])];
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
