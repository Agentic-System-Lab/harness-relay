import Base

# Formal model of Harness Relay's TaskMap density, semantic zoom, full-lineage highlighting,
# status filtering / chain isolation, and fullscreen details-pane invariants.
# Mirrors `src/web/taskMap.ts` (`defaultMapDensity`, `resolveMapDensity`, `effectiveMapCompact`,
# `mapEdgeVisual`, `mapNodeDimmed`, `mapTaskVisible`, `mapDetailsMode`, `mapFullscreenEscapeAction`)
# and `src/web/components/TaskMap.tsx`.

type CountBand is Data:
  CountBelow7{}
  CountAtLeast7{}

type DensityChoice is Data:
  DensityAuto{}
  DensityCompact{}
  DensityDetailed{}

type DensityMode is Data:
  ModeCompact{}
  ModeDetailed{}

type ZoomBand is Data:
  ZoomSemantic{}
  ZoomNormal{}
  ZoomIn{}

type LineageRole is Data:
  RoleFocus{}
  RoleDirect{}
  RoleExtended{}
  RoleUnrelated{}

type EdgeRole is Data:
  EdgeDirect{}
  EdgeChain{}
  EdgeShortcutBypass{}
  EdgeUnrelated{}

type EdgeVisual is Data:
  VisualOn{}
  VisualChain{}
  VisualOff{}

type MapFilter is Data:
  FilterAll{}
  FilterActive{}
  FilterAttention{}

type IsoState is Data:
  IsoOff{}
  IsoInChain{}
  IsoOutsideChain{}

type ViewportWidth is Data:
  ViewportWide{}
  ViewportNarrow{}

type DetailsMode is Data:
  DetailsHidden{}
  DetailsModalDrawer{}
  DetailsSideBySide{}
  DetailsModalSheet{}

type EscapeAction is Data:
  EscCloseDetails{}
  EscCloseFullscreen{}

type FocusTarget is Data:
  FocusNone{}
  FocusChosen{}
  FocusHovered{}

# Default density: compact once a map reaches 7+ connected tasks, detailed on smaller maps.
def default_density(band: CountBand) -> DensityMode:
  match band:
    case CountBelow7{}:
      ModeDetailed{}
    case CountAtLeast7{}:
      ModeCompact{}

# Explicit user density choice overrides the automatic default; DensityAuto falls back to default_density.
def resolved_density(band: CountBand, choice: DensityChoice) -> DensityMode:
  match choice:
    case DensityAuto{}:
      default_density(band)
    case DensityCompact{}:
      ModeCompact{}
    case DensityDetailed{}:
      ModeDetailed{}

def density_is_compact(mode: DensityMode) -> Bool:
  match mode:
    case ModeCompact{}:
      True{}
    case ModeDetailed{}:
      False{}

# Effective node compaction: true when resolved density is compact OR when zoomed out into semantic-compact range.
def effective_compact(band: CountBand, choice: DensityChoice, zoom: ZoomBand) -> Bool:
  match zoom:
    case ZoomSemantic{}:
      True{}
    case _:
      density_is_compact(resolved_density(band, choice))

# Line highlight tier when a task is focused:
# - direct 1-hop lines highlight brightest (`VisualOn`)
# - transitive 2-hop+ upstream/downstream chain lines highlight softly (`VisualChain`)
# - bypassing shortcuts (ancestor -> descendant skipping focus) and unrelated lines stay dimmed (`VisualOff`)
def edge_visual(role: EdgeRole) -> EdgeVisual:
  match role:
    case EdgeDirect{}:
      VisualOn{}
    case EdgeChain{}:
      VisualChain{}
    case EdgeShortcutBypass{}:
      VisualOff{}
    case EdgeUnrelated{}:
      VisualOff{}

# Only unrelated nodes dim when a task is focused; the focused task, direct neighbors, and extended lineage stay visible.
def node_dimmed(role: LineageRole) -> Bool:
  match role:
    case RoleFocus{}:
      False{}
    case RoleDirect{}:
      False{}
    case RoleExtended{}:
      False{}
    case RoleUnrelated{}:
      True{}

# Per-task finished & attention classification for the Task Map's status quick filters (`src/web/taskMap.ts`).
# A completed requirements-clarification (`discovery`) chat (`completed_discovery == True`, matching
# `Proj.discovery_is_completed` and `ChatView`'s "Requirements clarified" banner) is ALWAYS finished and
# NEVER needs attention, so it is excluded from both the Active ("未完成") and Needs attention ("需注意")
# filters and counts. Any other task requires `done_signal` with no blocker (`!held && !stalled && !unshared`)
# to count as finished, and surfaces under Needs attention iff `has_attention_signal` is true.
def task_is_finished(
  completed_discovery: Bool,
  done_signal: Bool,
  held: Bool,
  stalled: Bool,
  unshared: Bool
) -> Bool:
  match completed_discovery:
    case True{}:
      True{}
    case False{}:
      match done_signal held stalled unshared:
        case True{} False{} False{} False{}:
          True{}
        case _ _ _ _:
          False{}

def task_needs_attention(
  completed_discovery: Bool,
  has_attention_signal: Bool
) -> Bool:
  match completed_discovery has_attention_signal:
    case True{} _:
      False{}
    case False{} True{}:
      True{}
    case False{} False{}:
      False{}

# Task visibility under lineage isolation and status quick filters:
# Isolation takes strict precedence over status filters so the entire upstream/downstream chain stays intact.
def task_visible(iso: IsoState, filt: MapFilter, finished: Bool, attention: Bool) -> Bool:
  match iso:
    case IsoInChain{}:
      True{}
    case IsoOutsideChain{}:
      False{}
    case IsoOff{}:
      match filt:
        case FilterAll{}:
          True{}
        case FilterActive{}:
          Bool.not(finished)
        case FilterAttention{}:
          attention

# Details presentation mode:
# - Inline map preserves modal drawer/sheet when a task is chosen.
# - Fullscreen map (> 820px) shows a non-blocking side-by-side pane; narrow fullscreen uses a modal sheet.
def details_mode(expanded: Bool, width: ViewportWidth, has_chosen: Bool) -> DetailsMode:
  match expanded width has_chosen:
    case _ _ False{}:
      DetailsHidden{}
    case False{} _ True{}:
      DetailsModalDrawer{}
    case True{} ViewportWide{} True{}:
      DetailsSideBySide{}
    case True{} ViewportNarrow{} True{}:
      DetailsModalSheet{}

# Escape key handling for the fullscreen overlay:
# On wide viewports with the non-blocking side-by-side details pane open, Escape closes details first;
# otherwise Escape closes fullscreen (on narrow viewports, the modal sheet's own dialog handler runs on top first).
def fullscreen_escape_action(width: ViewportWidth, has_chosen: Bool) -> EscapeAction:
  match width has_chosen:
    case ViewportWide{} True{}:
      EscCloseDetails{}
    case _ _:
      EscCloseFullscreen{}

# Focus resolution for lineage highlighting:
# A hidden (filtered-out or outside-chain) task can never drive map focus and dim the visible graph.
def resolve_focus(
  has_chosen: Bool,
  chosen_visible: Bool,
  has_hovered: Bool,
  hovered_visible: Bool
) -> FocusTarget:
  match has_chosen chosen_visible has_hovered hovered_visible:
    case True{} True{} _ _:
      FocusChosen{}
    case _ _ True{} True{}:
      FocusHovered{}
    case _ _ _ _:
      FocusNone{}
