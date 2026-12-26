import { existsSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { runSync } from './process';

/*
 * Memory scope normalization (P1 M4):
 * Normalizes a working directory via realpath + git repo/worktree resolution so subdirectories,
 * symlinks, and git worktrees of the SAME repository share their `project` memory scope while
 * strictly preserving hard isolation between unrelated repositories (N12 rejected).
 *
 * Original `cwd` is always kept intact on the note (expand-contract); `normalizedCwd` is stored
 * alongside it.
 */

const cache = new Map<string, string>();
const MAX_CACHE = 512;

/**
 * Resolve `cwd` to its canonical repository root (handling symlinks and git worktrees) or its
 * normalized realpath when outside git. Never throws; returns `resolve(cwd)` on error.
 */
export function normalizeMemoryPath(cwd: string | undefined): string | undefined {
  if (!cwd || !cwd.trim()) return undefined;
  const raw = cwd.trim();
  const cached = cache.get(raw);
  if (cached !== undefined) return cached;

  let canonical: string;
  try {
    canonical = existsSync(raw) ? realpathSync.native(raw) : resolve(raw);
  } catch {
    canonical = resolve(raw);
  }

  // If `canonical` exists inside a git repository or git worktree, map to the main repository root
  // via `git rev-parse --git-common-dir` (points to `<main-repo>/.git` for worktrees & subdirs).
  // Safety flags match `workspace.ts` so reading an agent-writable repo never runs repo hooks/fsmonitor/helpers.
  if (existsSync(canonical)) {
    try {
      const common = runSync(
        'git',
        [
          '-c',
          'core.hooksPath=/dev/null',
          '-c',
          'core.fsmonitor=false',
          '-c',
          'protocol.allow=never',
          '-c',
          'gc.auto=0',
          '-c',
          'maintenance.auto=false',
          '-C',
          canonical,
          'rev-parse',
          '--git-common-dir',
        ],
        {
          timeoutMs: 1500,
          env: { ...process.env, GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0' },
        },
      );
      if (common.status === 0 && common.stdout.trim()) {
        const gitDir = resolve(canonical, common.stdout.trim());
        const realGitDir = existsSync(gitDir) ? realpathSync.native(gitDir) : gitDir;
        // Standard repo: `<root>/.git` -> `<root>`; bare repo stays as `<realGitDir>`.
        const base = realGitDir.endsWith('/.git') || realGitDir.endsWith('\\.git') ? dirname(realGitDir) : realGitDir;
        if (base && base !== '/' && existsSync(base)) {
          canonical = base;
        }
      }
    } catch {
      /* not a git repo or git unavailable: keep realpath */
    }
  }

  if (cache.size >= MAX_CACHE) cache.clear();
  cache.set(raw, canonical);
  return canonical;
}

/** Clear the path normalization cache (for tests). */
export function clearMemoryPathCache(): void {
  cache.clear();
}

/** Normalize a list of working directories (deduplicated, preserving originals and canonical roots). */
export function normalizeMemoryCwds(cwds: readonly string[]): string[] {
  const out = new Set<string>();
  for (const c of cwds) {
    if (!c) continue;
    out.add(c);
    const norm = normalizeMemoryPath(c);
    if (norm) out.add(norm);
  }
  return [...out];
}
