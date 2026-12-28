import Base

# Formal model of Project Sharing (multi-file secret gist, zero-JS sandboxed viewer with
# strictly scoped same-gist top-frame navigation):
# - Viewer link rewrite policy (`viewer_link_mode`, `link_uses_top_target`):
#   Only validated `relay-share-page:` links targeting a whitelisted subpage (`index.html` or
#   `task-N.html`) of the current gist may use `target="_top"`. External http/https/mailto links
#   always open in a new tab with `noopener noreferrer`; all other schemes (`javascript:`, `data:`,
#   malformed or unwhitelisted page targets) are blocked and never clickable.
# - Upload transport selection (`project_share_upload_mode`):
#   0 task subpages use single-file `gh gist create`; >=1 task subpages use git-pushed multi-page
#   gist so every page independently keeps the 10 MB GitHub raw-file budget.
# - Task eligibility & share creation gate (`project_task_shareable`, `project_share_can_create`):
#   Streaming or empty tasks are never shareable; creating a share requires content, no selected
#   streaming task, settled file checks, and file totals within limits.
# - Privacy & visibility filters (`project_ledger_shareable`, `project_message_shareable`):
#   Only `active` ledger entries are shared (never pending/rejected/superseded/archived), and
#   held cross-thread messages awaiting manual review are strictly excluded.

type LinkInput is Data:
  InEmpty{}
  InHashAnchor{}
  InValidProjectPage{}
  InInvalidProjectPage{}
  InExternalSafe{}
  InUnsafeScheme{}

type ViewerLinkMode is Data:
  LinkSamePage{}
  LinkSameGistTop{}
  LinkExternalBlank{}
  LinkBlocked{}

type UploadMode is Data:
  UploadSingleGist{}
  UploadMultiPageGit{}

type LedgerEntryStatus is Data:
  LedgerActive{}
  LedgerPending{}
  LedgerArchived{}

# Classifies a link inside a shared HTML page as rewritten by `site/assets/share.js`.
def viewer_link_mode(input: LinkInput) -> ViewerLinkMode:
  match input:
    case InEmpty{}:
      LinkBlocked{}
    case InHashAnchor{}:
      LinkSamePage{}
    case InValidProjectPage{}:
      LinkSameGistTop{}
    case InInvalidProjectPage{}:
      LinkBlocked{}
    case InExternalSafe{}:
      LinkExternalBlank{}
    case InUnsafeScheme{}:
      LinkBlocked{}

# Whether `site/assets/share.js` emits `target="_top"` for a link.
def link_uses_top_target(mode: ViewerLinkMode) -> Bool:
  match mode:
    case LinkSameGistTop{}:
      True{}
    case LinkSamePage{}:
      False{}
    case LinkExternalBlank{}:
      False{}
    case LinkBlocked{}:
      False{}

# Whether `site/assets/share.js` emits `target="_blank" rel="noopener noreferrer"`.
def link_uses_blank_noopener(mode: ViewerLinkMode) -> Bool:
  match mode:
    case LinkExternalBlank{}:
      True{}
    case LinkSamePage{}:
      False{}
    case LinkSameGistTop{}:
      False{}
    case LinkBlocked{}:
      False{}

# Upload strategy for a project's page gist based on number of included task subpages.
def project_share_upload_mode(has_subpages: Bool) -> UploadMode:
  match has_subpages:
    case True{}:
      UploadMultiPageGit{}
    case False{}:
      UploadSingleGist{}

# Whether a task conversation is eligible to be included as a subpage right now.
def project_task_shareable(streaming: Bool, has_messages: Bool) -> Bool:
  Bool.and(Bool.not(streaming), has_messages)

# Whether ProjectShareDialog allows creating the share right now.
def project_share_can_create(busy: Bool, has_content: Bool, selected_streaming: Bool, files_ready: Bool, files_over_limit: Bool, tasks_over_limit: Bool) -> Bool:
  Bool.and(
    Bool.not(busy),
    Bool.and(
      has_content,
      Bool.and(
        Bool.not(selected_streaming),
        Bool.and(
          files_ready,
          Bool.and(Bool.not(files_over_limit), Bool.not(tasks_over_limit))
        )
      )
    )
  )

# Whether a project working state ledger entry may appear on a shared project page.
def project_ledger_shareable(status: LedgerEntryStatus) -> Bool:
  match status:
    case LedgerActive{}:
      True{}
    case LedgerPending{}:
      False{}
    case LedgerArchived{}:
      False{}

# Whether a project cross-thread message may appear on a shared project page.
def project_message_shareable(held: Bool, has_text: Bool) -> Bool:
  Bool.and(Bool.not(held), has_text)

# Predicate helpers for universal laws.
def is_valid_project_page_input(input: LinkInput) -> Bool:
  match input:
    case InValidProjectPage{}:
      True{}
    case InEmpty{}:
      False{}
    case InHashAnchor{}:
      False{}
    case InInvalidProjectPage{}:
      False{}
    case InExternalSafe{}:
      False{}
    case InUnsafeScheme{}:
      False{}

def is_ledger_active(status: LedgerEntryStatus) -> Bool:
  match status:
    case LedgerActive{}:
      True{}
    case LedgerPending{}:
      False{}
    case LedgerArchived{}:
      False{}

# Whether `clipSvgLabel` in `src/web/projectShare.ts` appends `…` to keep a shared SVG task map label
# within its fixed node box (visual display-width budget accounting for 2x wide CJK/emoji glyphs).
def svg_label_uses_ellipsis(non_empty: Bool, has_budget: Bool, exceeds_visual_budget: Bool) -> Bool:
  match non_empty:
    case False{}:
      False{}
    case True{}:
      match has_budget:
        case False{}:
          False{}
        case True{}:
          exceeds_visual_budget

