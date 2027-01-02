import Base

# Formal model of Harness Relay's horizontal-overflow prevention and side-panel navbar invariants:
#   - Vertical-only scroll containers: in CSS, setting `overflow-y: auto` while leaving `overflow-x`
#     at its default `visible` computes `overflow-x` to `auto`, letting any wider descendant turn
#     the message stream or panel body horizontally scrollable. Every vertical-only scroll pane
#     MUST declare explicit `overflow-x: hidden` (or `clip`).
#   - Dynamic-label buttons (task titles, member names, filenames, route/adjustment actions):
#     MUST allow wrapping (`white-space: normal`) and use a half-single-line rounded-box radius
#     (never `nowrap`, never `border-radius: 999px` which distorts wrapped buttons into ovals).
#   - Unified side-panel header (`ProjectAskPanel`, `LeadAskPanel`, `SideFollowUpPanel`):
#     1. Badges and subtitle always sit on a dedicated full-width meta row so they never crush
#        the identity column beside action buttons.
#     2. All header controls (`Close`, `+ New question`, `Clear`, `Delete`) keep uniform compact
#        28px visual height on both fine and coarse pointers (matching `DialogClose`).
#     3. On coarse pointers (`pointer: coarse`), every header control achieves >= 44px touch reach
#        via non-overlapping `::after` geometry.
#   - Eager-component stylesheet delivery (Vite CSS code-splitting):
#     Every CSS selector rendered by an eagerly mounted component (e.g. `.xp-sidebar-map-btn` in
#     `SidebarGroups.tsx`) MUST reside in an eagerly imported stylesheet (`styles.css`), NEVER only
#     in a lazy-loaded chunk's stylesheet (`crossProject.css`), or first paint renders unstyled
#     until the user triggers that lazy route once.
#   - Settings → Advanced bounded-height scrollable cards (`HandoffsCard`, `SharesCard`):
#     1. Both `.handoff-folders-scroll` (Secrets and commands) and `.share-list.share-list-scroll`
#        (Shared conversations) declare a bounded `max-height`, `overflow-y: auto`, and explicit
#        `overflow-x: hidden` across both desktop and compact mobile viewports.
#     2. Card headers, descriptions, bulk-action toolbars, and status/error notes remain outside
#        the scroll container so actions and context never scroll out of view.
#     3. Empty states render no oversized scroll container; overflowing populated lists always
#        scroll vertically inside the fixed height cap.
#   - Unified dropdown pickers across all viewport sizes (`CliPicker`, `VoiceCard` recognition language,
#     `ToolsSettings` shared memory scope):
#     1. Every picker renders a native `<select>` across all viewport classes (320px narrow phone,
#        360-412px phone, 768-1024px tablet, 1280px+ desktop) — never a horizontally scrolling
#        segmented button row.
#     2. Horizontal scroll is always disabled (`horizontal_scroll == False`), preventing scrollbar
#        clutter and overflow on every device size.
#     3. On coarse pointers (`pointer: coarse`), every picker declares `min-height: 44px`.
#     4. Paused-provider assignment guard is preserved (paused non-current providers stay disabled).
# Mirrors:
#   - `src/web/sideFollowUp.ts` (`effectiveOverflowX`, `scrollPaneHorizontalLocked`,
#     `requiredOverflowX`, `buttonWrapValid`, `sidePanelHeaderPolicy`,
#     `stylesheetLoaded`, `requiredStylesheetLoad`, `cssPlacementValid`, `styledBeforeFirstClick`,
#     `settingsCardScrollPolicy`, `settingsScrollBoxValid`, `settingsCardScrollsWhenOverflow`,
#     `dropdownPickerPolicy`, `dropdownPickerValid`)
#   - `src/web/components/CliPicker.tsx`, `src/web/components/VoiceSettings.tsx`,
#     `src/web/components/ToolsSettings.tsx`
#   - `src/web/styles.css`, `src/web/handoffs.css`, `src/web/taskBoard.css`, `src/web/dialogs.css`,
#     `src/web/meetings.css`, `src/web/crossProject.css`

type ScrollPaneAxis is Data:
  AxisVerticalOnly{}
  AxisHorizontal{}
  AxisBoth{}

type OverflowXPolicy is Data:
  OverflowXHidden{}
  OverflowXClip{}
  OverflowXAuto{}
  OverflowXVisible{}

type ButtonLabelKind is Data:
  LabelDynamic{}
  LabelFixedShort{}

type WrapPolicy is Data:
  WrapNormal{}
  WrapNowrap{}

type RadiusPolicy is Data:
  RadiusRoundedBox{}
  RadiusPill999{}

type ButtonStyleSpec is Data:
  ButtonSpec{wrap: WrapPolicy, radius: RadiusPolicy}

type SidePanelKind is Data:
  PanelProjectAsk{}
  PanelLeadAsk{}
  PanelSideFollowUp{}

type PointerKind is Data:
  PointerFine{}
  PointerCoarse{}

type HeaderControlKind is Data:
  CtrlClose{}
  CtrlNewQuestion{}
  CtrlClear{}
  CtrlDelete{}

type HeaderLayoutSpec is Data:
  HeaderSpec{
    meta_full_width: Bool,
    visual_compact_28: Bool,
    touch_reach_44: Bool,
    no_adjacent_overlap: Bool
  }

# CSS Overflow Module promotion rule: when `overflow-y: auto` is set and `overflow-x` is `visible`,
# browsers compute `overflow-x` to `auto`.
def effective_overflow_x(y_auto: Bool, declared_x: OverflowXPolicy) -> OverflowXPolicy:
  match y_auto declared_x:
    case True{} OverflowXVisible{}:
      OverflowXAuto{}
    case _ x:
      x

def overflow_x_is_locked(x: OverflowXPolicy) -> Bool:
  match x:
    case OverflowXHidden{}:
      True{}
    case OverflowXClip{}:
      True{}
    case OverflowXAuto{}:
      False{}
    case OverflowXVisible{}:
      False{}

# Required declared `overflow-x` for each scroll pane axis.
def required_overflow_x(axis: ScrollPaneAxis) -> OverflowXPolicy:
  match axis:
    case AxisVerticalOnly{}:
      OverflowXHidden{}
    case AxisHorizontal{}:
      OverflowXAuto{}
    case AxisBoth{}:
      OverflowXAuto{}

# Whether a scroll container upholds its horizontal-overflow contract.
def scroll_pane_horizontal_locked(axis: ScrollPaneAxis, y_auto: Bool, declared_x: OverflowXPolicy) -> Bool:
  match axis:
    case AxisVerticalOnly{}:
      overflow_x_is_locked(effective_overflow_x(y_auto, declared_x))
    case AxisHorizontal{}:
      True{}
    case AxisBoth{}:
      True{}

# Canonical button wrap & radius policy by label kind.
def button_policy(kind: ButtonLabelKind) -> ButtonStyleSpec:
  match kind:
    case LabelDynamic{}:
      ButtonSpec{WrapNormal{}, RadiusRoundedBox{}}
    case LabelFixedShort{}:
      ButtonSpec{WrapNowrap{}, RadiusPill999{}}

# Whether a button's wrap and radius settings uphold the design-language contract.
def button_wrap_valid(kind: ButtonLabelKind, wrap: WrapPolicy, radius: RadiusPolicy) -> Bool:
  match kind wrap radius:
    case LabelDynamic{} WrapNormal{} RadiusRoundedBox{}:
      True{}
    case LabelDynamic{} _ _:
      False{}
    case LabelFixedShort{} WrapNowrap{} _:
      True{}
    case LabelFixedShort{} WrapNormal{} RadiusRoundedBox{}:
      True{}
    case LabelFixedShort{} WrapNormal{} RadiusPill999{}:
      False{}

def button_spec_valid(kind: ButtonLabelKind, spec: ButtonStyleSpec) -> Bool:
  match spec:
    case ButtonSpec{w, r}:
      button_wrap_valid(kind, w, r)

# Unified side-panel header policy across ProjectAskPanel, LeadAskPanel, and SideFollowUpPanel.
def side_panel_header_policy(
  panel: SidePanelKind,
  pointer: PointerKind,
  ctrl: HeaderControlKind
) -> HeaderLayoutSpec:
  match panel pointer ctrl:
    case _ PointerFine{} _:
      HeaderSpec{True{}, True{}, False{}, True{}}
    case _ PointerCoarse{} _:
      HeaderSpec{True{}, True{}, True{}, True{}}

def header_meta_full_width(spec: HeaderLayoutSpec) -> Bool:
  match spec:
    case HeaderSpec{m, _, _, _}:
      m

def header_visual_compact(spec: HeaderLayoutSpec) -> Bool:
  match spec:
    case HeaderSpec{_, v, _, _}:
      v

def header_touch_reach_44(spec: HeaderLayoutSpec) -> Bool:
  match spec:
    case HeaderSpec{_, _, t, _}:
      t

def header_no_adjacent_overlap(spec: HeaderLayoutSpec) -> Bool:
  match spec:
    case HeaderSpec{_, _, _, n}:
      n

# Eager-component stylesheet delivery contract (Vite CSS code-splitting).
type ComponentMount is Data:
  MountEager{}
  MountLazy{}

type StylesheetLoad is Data:
  SheetEager{}
  SheetLazy{}

def stylesheet_loaded(sheet: StylesheetLoad, lazy_visited: Bool) -> Bool:
  match sheet lazy_visited:
    case SheetEager{} _:
      True{}
    case SheetLazy{} True{}:
      True{}
    case SheetLazy{} False{}:
      False{}

def required_stylesheet_load(mount: ComponentMount) -> StylesheetLoad:
  match mount:
    case MountEager{}:
      SheetEager{}
    case MountLazy{}:
      SheetLazy{}

def css_placement_valid(mount: ComponentMount, sheet: StylesheetLoad) -> Bool:
  match mount sheet:
    case MountEager{} SheetEager{}:
      True{}
    case MountEager{} SheetLazy{}:
      False{}
    case MountLazy{} _:
      True{}

def styled_before_first_click(mount: ComponentMount, sheet: StylesheetLoad) -> Bool:
  match mount sheet:
    case MountEager{} s:
      stylesheet_loaded(s, False{})
    case MountLazy{} _:
      True{}

# Bounded-height scrollable Settings → Advanced cards (`HandoffsCard`, `SharesCard`).
type SettingsScrollCard is Data:
  CardHandoffs{}
  CardShares{}

type ScrollBoxSpec is Data:
  BoxSpec{
    has_max_height: Bool,
    y_auto: Bool,
    declared_x: OverflowXPolicy,
    header_outside_scroll: Bool
  }

def settings_card_scroll_policy(card: SettingsScrollCard, compact: Bool) -> ScrollBoxSpec:
  match card compact:
    case _ _:
      BoxSpec{True{}, True{}, OverflowXHidden{}, True{}}

def settings_scroll_box_valid(spec: ScrollBoxSpec) -> Bool:
  match spec:
    case BoxSpec{True{}, True{}, declared_x, True{}}:
      scroll_pane_horizontal_locked(AxisVerticalOnly{}, True{}, declared_x)
    case _:
      False{}

def settings_card_scrolls_when_overflow(
  has_items: Bool,
  content_exceeds_cap: Bool,
  spec: ScrollBoxSpec
) -> Bool:
  match has_items content_exceeds_cap:
    case True{} True{}:
      settings_scroll_box_valid(spec)
    case _ _:
      False{}

# Unified dropdown pickers across every viewport size (`CliPicker`, `VoiceCard` language, `ToolsSettings` memory scope).
type DropdownPickerKind is Data:
  PickerCli{}
  PickerVoiceLanguage{}
  PickerMemoryScope{}

type ViewportClass is Data:
  ViewportNarrowPhone{}
  ViewportPhone{}
  ViewportTablet{}
  ViewportDesktop{}

type PickerControlKind is Data:
  ControlNativeSelect{}
  ControlHorizontalSegmented{}

type PickerSpec is Data:
  PickerSpec{
    control: PickerControlKind,
    horizontal_scroll: Bool,
    touch_height_44: Bool,
    preserves_paused_guard: Bool
  }

def dropdown_picker_policy(
  picker: DropdownPickerKind,
  viewport: ViewportClass,
  pointer: PointerKind
) -> PickerSpec:
  match picker viewport pointer:
    case _ _ PointerFine{}:
      PickerSpec{ControlNativeSelect{}, False{}, False{}, True{}}
    case _ _ PointerCoarse{}:
      PickerSpec{ControlNativeSelect{}, False{}, True{}, True{}}

def picker_control(spec: PickerSpec) -> PickerControlKind:
  match spec:
    case PickerSpec{c, _, _, _}:
      c

def picker_horizontal_scroll(spec: PickerSpec) -> Bool:
  match spec:
    case PickerSpec{_, h, _, _}:
      h

def dropdown_picker_valid(pointer: PointerKind, spec: PickerSpec) -> Bool:
  match pointer spec:
    case PointerFine{} PickerSpec{ControlNativeSelect{}, False{}, _, True{}}:
      True{}
    case PointerCoarse{} PickerSpec{ControlNativeSelect{}, False{}, True{}, True{}}:
      True{}
    case _ _:
      False{}
