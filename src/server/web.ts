import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveStatic } from '@hono/node-server/serve-static';
import type { Hono } from 'hono';
import { CONFIG } from './config';
import { uiCspPolicy } from './ports';
import { servingPort } from './relaySandbox';

export type WebAppSource = 'env' | 'bundled' | 'cwd';

/** Reads `RELAY_WEB_DIR` exact-first, then case-insensitively (for plain Windows env objects). */
function readWebDirEnv(env: NodeJS.ProcessEnv): string | undefined {
  if (env.RELAY_WEB_DIR !== undefined) return env.RELAY_WEB_DIR;
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === 'relay_web_dir' && v !== undefined) return v;
  }
  return undefined;
}

/** Where a desktop-bundled `server.mjs` keeps its built web app: `web/` right next to itself. */
export function bundledWebAppDir(moduleUrl: string = import.meta.url): string | undefined {
  try {
    return join(dirname(fileURLToPath(moduleUrl)), 'web');
  } catch {
    return undefined;
  }
}

/**
 * Pure precedence gate for locating the built web app (mirrored formally by
 * `bend/install_lifecycle.bend`'s `web_app_dir_choice`):
 * - An explicit `RELAY_WEB_DIR` whose `index.html` exists always wins.
 * - Otherwise, a bundled desktop server whose sibling `web/index.html` exists ALWAYS recovers
 *   from that sibling `web/` folder (preventing "Web UI is not built" if `RELAY_WEB_DIR` was
 *   dropped, case-collided, or mangled across Windows/WSL2).
 * - Otherwise (unbundled source/test runs), keeps the explicit `RELAY_WEB_DIR` if set, else `dist/web`.
 */
export function webAppDirChoice(o: { hasEnv: boolean; envHasIndex: boolean; bundledHasIndex: boolean }): WebAppSource {
  if (o.hasEnv && o.envHasIndex) return 'env';
  if (o.bundledHasIndex) return 'bundled';
  if (o.hasEnv) return 'env';
  return 'cwd';
}

export interface ResolveWebAppDirOptions {
  /** Override sibling bundled web directory (defaults to `<dirname(import.meta.url)>/web`). */
  bundledDir?: string;
  /** Existence predicate for `<dir>/index.html` (injectable for tests). */
  hasIndex?: (dir: string) => boolean;
}

export interface ResolvedWebAppDir {
  dir: string;
  source: WebAppSource;
  envDir?: string;
  fellBackFromEnv: boolean;
}

/**
 * Resolves where the built web app lives, with automatic recovery to a bundled desktop server's
 * sibling `web/` directory when `RELAY_WEB_DIR` is missing or points to a folder without `index.html`.
 */
export function resolveWebAppDir(
  env: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
  opts: ResolveWebAppDirOptions = {},
): ResolvedWebAppDir {
  const raw = readWebDirEnv(env)?.trim() ?? '';
  const hasEnv = raw.length > 0;
  const envDir = hasEnv ? resolve(cwd, raw) : undefined;
  const bundledDir = opts.bundledDir !== undefined ? opts.bundledDir : bundledWebAppDir();
  const hasIndex = opts.hasIndex ?? ((dir: string) => existsSync(join(dir, 'index.html')));
  const envHasIndex = Boolean(envDir && hasIndex(envDir));
  const bundledHasIndex = Boolean(bundledDir && hasIndex(bundledDir));
  const source = webAppDirChoice({ hasEnv, envHasIndex, bundledHasIndex });
  const dir = source === 'env' ? envDir! : source === 'bundled' ? bundledDir! : resolve(cwd, 'dist/web');
  return {
    dir,
    source,
    ...(envDir ? { envDir } : {}),
    fellBackFromEnv: hasEnv && source === 'bundled',
  };
}

/**
 * Where the built web app is: `RELAY_WEB_DIR` when it is set and valid, else a bundled server's
 * sibling `web/` directory when present, else `RELAY_WEB_DIR` (if set) or `dist/web` in `cwd`.
 */
export function webAppDir(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd(), opts: ResolveWebAppDirOptions = {}): string {
  return resolveWebAppDir(env, cwd, opts).dir;
}

/**
 * Serve the built web app in `dir` (other paths get index.html, for the client's routes). Call it
 * after the API routes. Files in assets/ carry a hash of their content in their name, so a browser
 * keeps them for good, across reloads and app updates; index.html names the current ones, so it is
 * checked every time. Returns false when there is no build in `dir`.
 */
export function serveWebApp(
  app: Hono,
  dir: string,
  getPreviewDomain: () => string | { domain?: string; port?: number } | undefined = () => CONFIG.previewDomain,
): boolean {
  const index = join(dir, 'index.html');
  if (!existsSync(index)) return false;
  // serveStatic sets no Cache-Control, and headers set in its onFound come too late.
  app.use('/*', async (c, next) => {
    await next();
    if (!c.res.ok) return;
    if (c.res.headers.get('content-type')?.startsWith('text/html')) {
      const cfg = getPreviewDomain();
      const domain = typeof cfg === 'string' ? cfg : cfg?.domain;
      const httpsPort = typeof cfg === 'object' ? cfg?.port : undefined;
      c.header('Content-Security-Policy', uiCspPolicy(servingPort(), domain, { httpsPort }));
      c.header('X-Frame-Options', 'DENY');
      c.header('X-Content-Type-Options', 'nosniff');
      c.header('Referrer-Policy', 'no-referrer');
    }
    const asset = c.req.path.startsWith('/assets/');
    const avatar = c.req.path.startsWith('/avatars/');
    c.header('Cache-Control', asset ? 'private, max-age=31536000, immutable' : avatar ? 'private, max-age=86400' : 'no-cache');
  });
  app.use('/*', serveStatic({ root: dir }));
  // A missing asset is an error, not the page (which would then be kept under the asset's name).
  app.get('/assets/*', (c) => c.notFound());
  app.get('/avatars/*', (c) => c.notFound());
  app.get('*', serveStatic({ path: index }));
  return true;
}
