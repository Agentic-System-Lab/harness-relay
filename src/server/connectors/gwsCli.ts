import type { GwsConnection } from '../../shared/types';
import { findOnPath } from '../executable';
import { t } from '../i18n';
import { CommandNotFoundError, runProcess } from '../process';

/*
 * Local Google Workspace CLI (`gwscli`) detection and read-only Drive bridge, mirroring how
 * Harness Relay reuses an existing `gh` CLI sign-in for GitHub (`apps.ts`).
 * Every invocation runs `gwscli` directly through `runProcess()` with fixed subcommands and
 * validated arguments, never through a shell.
 */

export type GwsRunner = (args: string[], timeoutMs?: number) => Promise<{ code: number | null; stdout: string; stderr: string }>;

export const runGws: GwsRunner = async (args, timeoutMs = 15_000) => {
  const bin = findOnPath('gwscli', process.env, process.platform);
  if (!bin) throw new CommandNotFoundError('gwscli');
  const r = await runProcess({
    bin,
    args,
    cwd: process.cwd(),
    env: process.env,
    timeoutMs,
    maxCapture: 1024 * 1024,
  });
  if (r.timedOut) throw new Error(t().timedOut);
  return { code: r.code, stdout: r.stdout, stderr: r.stderr };
};

/** Extracts an account email from `gwscli auth status` JSON or plain-text output. */
export function parseGwsAuthStatus(stdout: string, stderr: string): { signedIn: boolean; account?: string } {
  const text = `${stdout}\n${stderr}`.trim();
  if (!text) return { signedIn: false };
  try {
    const data = JSON.parse(stdout) as Record<string, unknown>;
    const account =
      typeof data.email === 'string'
        ? data.email
        : typeof data.account === 'string'
          ? data.account
          : typeof data.user === 'string'
            ? data.user
            : undefined;
    if (account && /^[^\s@]+@[^\s@]+$/.test(account)) {
      const active = data.authenticated !== false && data.loggedIn !== false && data.signedIn !== false;
      return active ? { signedIn: true, account } : { signedIn: false };
    }
  } catch {
    /* Fall back to structured plain text lines */
  }
  if (/not (?:signed|logged) in|no active (?:account|credentials|session)|unauthenticated/i.test(text)) {
    return { signedIn: false };
  }
  const emailMatch = text.match(/\b([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/);
  if (emailMatch && /(?:signed in|logged in|authenticated|account|user|email)/i.test(text)) {
    return { signedIn: true, account: emailMatch[1]! };
  }
  return { signedIn: false };
}

/** Detects whether `gwscli` is installed locally and whether an account is signed in. */
export async function gwsStatus(gws: GwsRunner = runGws): Promise<GwsConnection> {
  try {
    const ver = await gws(['version'], 8_000);
    const version = ver.code === 0 ? ver.stdout.trim().split(/\r?\n/)[0]?.slice(0, 80) : undefined;
    const auth = await gws(['auth', 'status'], 10_000);
    const parsed = parseGwsAuthStatus(auth.stdout, auth.stderr);
    if (auth.code === 0 && parsed.signedIn && parsed.account) {
      return { status: 'connected', account: parsed.account, ...(version ? { version } : {}) };
    }
    return { status: 'signed-out', ...(version ? { version } : {}) };
  } catch (err) {
    if (err instanceof CommandNotFoundError) return { status: 'missing' };
    return { status: 'signed-out' };
  }
}

/** Read-only Drive search via local `gwscli` when no direct Google OAuth account is configured. */
export async function gwsDriveSearch(query: string, gws: GwsRunner = runGws): Promise<unknown> {
  const clean = query
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, 300);
  const args = clean ? ['drive', 'search_files', `--query=${clean}`, '--page-size=50'] : ['drive', 'list_recent_files', '--page-size=50'];
  const r = await gws(args, 20_000);
  if (r.code !== 0) throw new Error(t().appsGwsFailed);
  try {
    return JSON.parse(r.stdout);
  } catch {
    return { text: r.stdout.trim() };
  }
}

/** Read-only Google Docs read via local `gwscli` when no direct Google OAuth account is configured. */
export async function gwsDriveReadDocument(fileId: string, gws: GwsRunner = runGws): Promise<string> {
  if (!/^[a-zA-Z0-9_:@.][a-zA-Z0-9_:@.-]{0,299}$/.test(fileId) || fileId === '.' || fileId === '..') {
    throw new Error(t().invalidField('id'));
  }
  const r = await gws(['docs', 'get_document', `--document-id=${fileId}`], 20_000);
  if (r.code !== 0) throw new Error(t().appsGwsFailed);
  return r.stdout;
}
