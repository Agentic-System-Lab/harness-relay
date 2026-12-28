import Base
import ./permissions.bend as P

# Formal model of Interactive replies (Generative UI):
# - Declarative native UI (`relay-ui`) pause gating (`uiSpecAsks`, `takeGenerativeUi`)
# - Tool library feature toggle (`SettingsStore.generativeUiOn`)
# - Decision card submission invariants (`Orchestrator.answerUi`)
# - Branching reset (`Orchestrator.makeBranch`)
# - Sandboxed HTML widget bridge & local HTML file containment (`src/web/widget.ts`, `src/server/app.ts`)

type UiIntent is Data:
  UiExplore{}
  UiDecide{}
  UiUnspecified{}

# Whether a parsed `relay-ui` block asks the user and pauses the team (`uiSpecAsks` in src/shared/ui.ts).
def ui_block_asks(intent: UiIntent, has_inputs: Bool) -> Bool:
  match intent has_inputs:
    case UiExplore{} _:
      False{}
    case _ False{}:
      False{}
    case _ True{}:
      True{}

# Whether `takeGenerativeUi` extracts `relay-ui` / `relay-html` blocks when a turn finishes.
def can_extract_generative_ui(feature_on: Bool, block_valid: Bool) -> Bool:
  Bool.and(feature_on, block_valid)

# Whether `POST /api/conversations/:id/messages/:messageId/ui-answer` (`Orchestrator.answerUi`) accepts a submission.
def can_submit_ui_answer(
  is_asking_part: Bool,
  already_answered: Bool,
  is_waiting_reply: Bool,
  is_busy: Bool,
  schema_valid: Bool
) -> Bool:
  Bool.and(is_asking_part,
    Bool.and(Bool.not(already_answered),
      Bool.and(is_waiting_reply,
        Bool.and(Bool.not(is_busy), schema_valid))))

# Whether a copied `ui` part keeps its prior `answer` when branching a conversation (`makeBranch`).
# Only an asking card on the branch's waiting reply has its answer cleared so the user can re-answer;
# earlier answered cards in the branch history keep their recorded answers.
def branch_keeps_ui_answer(is_asking_part: Bool, is_waiting_in_branch: Bool, had_answer: Bool) -> Bool:
  Bool.and(Bool.not(Bool.and(is_asking_part, is_waiting_in_branch)), had_answer)

# Sandboxed `relay-html` bridge message types (`parseWidgetBridgeMessage` in src/web/widget.ts).
type WidgetAction is Data:
  WidgetHeight{}
  WidgetPrefill{}
  WidgetPropose{}
  WidgetError{}
  WidgetSelect{}

# A sandboxed HTML canvas can resize, prefill the composer, propose an answer for host confirmation,
# report bounded runtime/CSP errors, or report a user-selected region for host annotation:
# it NEVER auto-sends a chat message without an explicit user click outside the iframe.
def widget_bridge_auto_sends(action: WidgetAction) -> Bool:
  match action:
    case WidgetHeight{}:
      False{}
    case WidgetPrefill{}:
      False{}
    case WidgetPropose{}:
      False{}
    case WidgetError{}:
      False{}
    case WidgetSelect{}:
      False{}

# Whether `GET /api/conversations/:id/messages/:messageId/widget-file` serves a local HTML file.
def can_serve_widget_file(
  is_html_ext: Bool,
  inside_root: Bool,
  within_size_cap: Bool
) -> Bool:
  Bool.and(is_html_ext, Bool.and(inside_root, within_size_cap))

# App Preview injected bridge message types (`previewFrameError` / `previewFrameSelect` in src/web/appPreview.ts).
type PreviewBridgeAction is Data:
  PreviewError{}
  PreviewSelect{}

# The host accepts a preview bridge message ONLY from the active iframe with the exact preview origin.
def preview_bridge_accepts(source_matches: Bool, origin_matches: Bool) -> Bool:
  Bool.and(source_matches, origin_matches)

# An app preview bridge can report bounded errors or a user-selected region for host annotation:
# it NEVER auto-sends a chat message without an explicit user click outside the preview iframe.
def preview_bridge_auto_sends(action: PreviewBridgeAction) -> Bool:
  match action:
    case PreviewError{}:
      False{}
    case PreviewSelect{}:
      False{}

# App preview mode (`AppPreviewRequest['mode']` in src/shared/types.ts).
type PreviewMode is Data:
  PreviewStatic{}
  PreviewBuild{}
  PreviewServer{}
  PreviewContainer{}

# Whether an app preview may start or auto-refresh by itself without explicit user confirmation
# (`startsByItself` in src/web/appPreview.ts): static/npm run offline, while container builds can
# reach the network and require Full access.
def preview_auto_refresh_allowed(mode: PreviewMode, perm: P.Permission) -> Bool:
  match mode perm:
    case PreviewContainer{} P.Full{}:
      True{}
    case PreviewContainer{} _:
      False{}
    case _ _:
      True{}

# Whether pressing Escape while Point & ask is active exits annotation mode (`annotateEscapeAction` in src/web/widget.ts).
# Must yield to IME composition, any modal dialog above the panel (e.g. voice setup), or an active voice recording.
def annotate_escape_exits(is_composing: Bool, dialogs_above: Bool, voice_recording: Bool) -> Bool:
  Bool.and(Bool.not(is_composing), Bool.and(Bool.not(dialogs_above), Bool.not(voice_recording)))

# Whether an untrusted screenshot payload from a Point & ask iframe/canvas is accepted (`parseAnnotationScreenshot`).
def annotation_screenshot_valid(is_png_data_url: Bool, base64_ok: Bool, within_cap: Bool) -> Bool:
  Bool.and(is_png_data_url, Bool.and(base64_ok, within_cap))

# Whether a user-message attachment is rendered inline inside the Point & ask card rather than the generic attachment tray
# (`splitAnnotationAttachments` in src/web/widget.ts): only the first `point-and-ask-` image on an annotation message.
def annotation_attachment_is_inline_shot(
  is_annotation_msg: Bool,
  is_inline_image: Bool,
  has_prefix: Bool,
  already_picked: Bool
) -> Bool:
  Bool.and(is_annotation_msg,
    Bool.and(is_inline_image,
      Bool.and(has_prefix, Bool.not(already_picked))))

