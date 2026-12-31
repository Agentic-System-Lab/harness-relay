// Shared pure logic for Project Sharing (multi-file secret gist: `index.html` project hub +
// per-task `task-<n>.html` pages, optional second files gist, same-tab viewer navigation).
// Formal security & state invariants are proved in `bend/project_share.bend` / `LAWS.bend` / `PROOF.bend`.

import type { LedgerState, ProjectShareSections } from './types';

/** The root hub page inside a shared project gist. */
export const PROJECT_SHARE_INDEX = 'index.html';

/** Valid subpage filename inside a shared project gist: `task-1.html` through `task-9999.html`. */
export const PROJECT_SHARE_TASK_FILE = /^task-[1-9]\d{0,3}\.html$/;

/** Valid in-page anchor id carried across project subpages (e.g. `msg-<uuid>`, `board`, `overview`). */
export const PROJECT_SHARE_ANCHOR = /^[A-Za-z0-9_-]{1,128}$/;

/** Internal placeholder href scheme linking between pages inside the same shared project gist. */
export const PROJECT_PAGE_SCHEME = 'relay-share-page:';

/** Builds the deterministic gist filename for the 1-based `index`-th task subpage (`task-1.html`, ...). */
export function projectTaskFile(index: number): string {
  if (!Number.isSafeInteger(index) || index < 1 || index > 9999) {
    throw new Error(`invalid project task subpage index: ${index}`);
  }
  return `task-${index}.html`;
}

/** Whether `file` is a valid task subpage filename (`task-1.html`..`task-9999.html`). */
export function isProjectTaskFile(file: string): boolean {
  return PROJECT_SHARE_TASK_FILE.test(file);
}

/** Whether `file` is a valid page filename inside a shared project gist (`index.html` or `task-<n>.html`). */
export function isProjectPageFile(file: string): boolean {
  return file === PROJECT_SHARE_INDEX || PROJECT_SHARE_TASK_FILE.test(file);
}

/** Whether `anchor` is a safe fragment identifier for cross-page target navigation. */
export function isProjectShareAnchor(anchor: string): boolean {
  return PROJECT_SHARE_ANCHOR.test(anchor);
}

/**
 * Builds an internal project subpage placeholder href (`relay-share-page:task-1.html` or
 * `relay-share-page:task-1.html#msg-abc`). `site/assets/share.js` rewrites ONLY validated
 * placeholders of this form into same-gist `target="_top"` viewer URLs.
 */
export function projectPageHref(file: string, anchor?: string): string {
  if (!isProjectPageFile(file)) throw new Error(`invalid project share page file: ${file}`);
  if (anchor !== undefined && (file === PROJECT_SHARE_INDEX || !isProjectShareAnchor(anchor))) {
    throw new Error(`invalid project share anchor: ${anchor}`);
  }
  return `${PROJECT_PAGE_SCHEME}${file}${anchor ? `#${anchor}` : ''}`;
}

/**
 * Parses a `relay-share-page:<file>[#<anchor>]` placeholder href.
 * Returns undefined for any malformed file name, path traversal, invalid anchor, or other scheme.
 */
export function parseProjectPageHref(href: string): { file: string; anchor?: string } | undefined {
  if (!href.startsWith(PROJECT_PAGE_SCHEME)) return undefined;
  const rest = href.slice(PROJECT_PAGE_SCHEME.length);
  const hash = rest.indexOf('#');
  const file = hash < 0 ? rest : rest.slice(0, hash);
  const anchor = hash < 0 ? undefined : rest.slice(hash + 1);
  if (!isProjectPageFile(file)) return undefined;
  if (anchor !== undefined && (file === PROJECT_SHARE_INDEX || !isProjectShareAnchor(anchor))) return undefined;
  return anchor ? { file, anchor } : { file };
}

/**
 * Security classification of a link rewritten by the viewer (`site/assets/share.js`), mirrored in
 * `bend/project_share.bend` (`viewer_link_mode`):
 * - `same-page`: `#…` anchor rewritten to `about:srcdoc#…` (no target)
 * - `same-gist-top`: validated `relay-share-page:` rewritten to viewer URL on same gist with `target="_top"`
 * - `external-blank`: `http:`, `https:`, `mailto:` rewritten with `target="_blank" rel="noopener noreferrer"`
 * - `blocked`: any other scheme (`javascript:`, `data:`, invalid `relay-share-page:`, relative paths) — never clickable
 */
export type ViewerLinkMode = 'same-page' | 'same-gist-top' | 'external-blank' | 'blocked';

export function classifyViewerLink(href: string): ViewerLinkMode {
  const trimmed = href.trim();
  if (!trimmed) return 'blocked';
  if (trimmed.startsWith('#')) return 'same-page';
  if (trimmed.startsWith(PROJECT_PAGE_SCHEME)) return parseProjectPageHref(trimmed) ? 'same-gist-top' : 'blocked';
  if (/^(?:https?:|mailto:)/i.test(trimmed)) return 'external-blank';
  return 'blocked';
}

/**
 * How a project's page gist is uploaded (`bend/project_share.bend`: `project_share_upload_mode`):
 * - `single-gist`: overview only (0 task subpages) → standard `gh gist create` with `index.html`
 * - `multi-page-git`: overview + ≥1 task subpages → `gh api` + `pushToGist()` with `[index.html, task-1.html, ...]`
 */
export function projectShareUploadMode(taskPageCount: number): 'single-gist' | 'multi-page-git' {
  return taskPageCount > 0 ? 'multi-page-git' : 'single-gist';
}

/**
 * Whether a project task conversation can be included in a share right now (`bend/project_share.bend`:
 * `project_task_shareable`): never while any reply is still streaming, and requires at least one message.
 */
export function projectTaskShareable(streaming: boolean, messageCount: number): boolean {
  return !streaming && messageCount > 0;
}

/** Whether any optional project content section is enabled in `sections`. */
export function hasProjectShareContent(sections: ProjectShareSections, selectedTaskCount: number): boolean {
  return (
    sections.goal ||
    sections.map ||
    sections.board ||
    sections.messages ||
    sections.ledger ||
    Boolean(sections.whiteboard) ||
    selectedTaskCount > 0
  );
}

/**
 * Whether the ProjectShareDialog's primary Create button is enabled (`bend/project_share.bend`:
 * `project_share_can_create`).
 */
export function projectShareCanCreate(o: {
  busy: boolean;
  hasContent: boolean;
  selectedStreaming: boolean;
  filesReady: boolean;
  filesOverLimit: boolean;
  tasksOverLimit?: boolean;
}): boolean {
  return !o.busy && o.hasContent && !o.selectedStreaming && o.filesReady && !o.filesOverLimit && !o.tasksOverLimit;
}

/**
 * Whether a project ledger entry is safe and appropriate to render in a shared project page
 * (`bend/project_share.bend`: `project_ledger_shareable`): ONLY `active` entries; pending review
 * drafts, rejected, superseded, or archived entries are strictly excluded.
 */
export function projectLedgerShareable(state: LedgerState): boolean {
  return state === 'active';
}

/**
 * Whether a project cross-thread message may appear on a shared project page
 * (`bend/project_share.bend`: `project_message_shareable`): never a held message awaiting manual
 * approval, and never an empty message.
 */
export function projectMessageShareable(held: boolean, hasText: boolean): boolean {
  return !held && hasText;
}

/**
 * Validates that a list of subpage filenames for a project share is strictly well-formed:
 * non-empty unique `task-<n>.html` names within `maxPages`.
 */
export function validProjectSubpages(files: readonly string[], maxPages: number): boolean {
  if (files.length > maxPages) return false;
  const seen = new Set<string>();
  for (const file of files) {
    if (!isProjectTaskFile(file)) return false;
    const key = file.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

/** Default project share sections based on what the project actually has. */
export function defaultProjectShareSections(o: {
  hasTasks: boolean;
  hasCards: boolean;
  hasMessages: boolean;
  hasActiveLedger: boolean;
  hasWhiteboard?: boolean;
}): ProjectShareSections {
  return {
    goal: true,
    map: o.hasTasks,
    board: o.hasCards,
    messages: o.hasMessages,
    ledger: o.hasActiveLedger,
    ...(o.hasWhiteboard ? { whiteboard: true } : {}),
  };
}
