import Base
import ./permissions.bend as P
import ./features.bend as F

# Formal model of Settings → Advanced → Labs → Proactive assistant.
# Mirrors `src/shared/proactive.ts`, `src/server/proactive.ts`, `src/server/proactiveRouter.ts`,
# and `src/server/proactiveMemory.ts`.

type ProactiveMode is Data:
  ModeOff{}
  ModeAmbient{}

type CaptureTrigger is Data:
  TrigAmbient{}
  TrigHotkey{}

type ProactiveDelivery is Data:
  DelInbox{}
  DelNudge{}
  DelToast{}

# Finite exponential backoff steps (maps in TS to 1x, 2x, 4x, 8x, min(16x, 1800s)).
type CooldownStep is Data:
  Cd0{}
  Cd1{}
  Cd2{}
  Cd3{}
  CdMax{}

def cooldown_rank(s: CooldownStep) -> Nat:
  match s:
    case Cd0{}:
      0n
    case Cd1{}:
      1n
    case Cd2{}:
      2n
    case Cd3{}:
      3n
    case CdMax{}:
      4n

def next_cooldown_step(s: CooldownStep) -> CooldownStep:
  match s:
    case Cd0{}:
      Cd1{}
    case Cd1{}:
      Cd2{}
    case Cd2{}:
      Cd3{}
    case Cd3{}:
      CdMax{}
    case CdMax{}:
      CdMax{}

def step_le(a: CooldownStep, b: CooldownStep) -> Bool:
  Cmp.is_le(Nat.cmp(cooldown_rank(a), cooldown_rank(b)))

# 1. Tier-0 capture gate (`proactiveCaptureGate` in src/shared/proactive.ts).
def proactive_capture_gate(
  mode: ProactiveMode,
  trigger: CaptureTrigger,
  paused: Bool,
  host_idle_or_asleep: Bool,
  meeting_recording: Bool,
  wayland_ambient: Bool,
  permission_ok: Bool,
  window_excluded: Bool
) -> Bool:
  match mode:
    case ModeOff{}:
      False{}
    case ModeAmbient{}:
      match trigger:
        case TrigHotkey{}:
          match permission_ok:
            case False{}:
              False{}
            case True{}:
              Bool.not(window_excluded)
        case TrigAmbient{}:
          match permission_ok:
            case False{}:
              False{}
            case True{}:
              match window_excluded:
                case True{}:
                  False{}
                case False{}:
                  Bool.and(
                    Bool.not(paused),
                    Bool.and(
                      Bool.not(host_idle_or_asleep),
                      Bool.and(Bool.not(meeting_recording), Bool.not(wayland_ambient))
                    )
                  )

# 2. Local-first vision privacy gate (`proactiveVisionTargetAllowed` in src/shared/proactive.ts).
def proactive_vision_target_allowed(is_local: Bool, allow_cloud_vision: Bool) -> Bool:
  Bool.or(is_local, allow_cloud_vision)

# 3. Observer & Judge always run toolless (empty toolset).
def proactive_observer_offers_tools(mode: ProactiveMode, trigger: CaptureTrigger) -> Bool:
  match mode trigger:
    case _ _:
      False{}

# 4. Push notification / floating toast gate (`proactivePushGate` in src/shared/proactive.ts).
def proactive_push_gate(
  delivery: ProactiveDelivery,
  cooldown_active: Bool,
  support_feedback_blocked: Bool,
  in_grace_period: Bool,
  fullscreen: Bool,
  meeting_recording: Bool,
  relay_focused: Bool
) -> Bool:
  match delivery:
    case DelInbox{}:
      False{}
    case DelNudge{}:
      Bool.and(
        Bool.not(cooldown_active),
        Bool.and(
          Bool.not(support_feedback_blocked),
          Bool.and(
            Bool.not(in_grace_period),
            Bool.and(
              Bool.not(fullscreen),
              Bool.and(Bool.not(meeting_recording), Bool.not(relay_focused))
            )
          )
        )
      )
    case DelToast{}:
      Bool.and(
        Bool.not(cooldown_active),
        Bool.and(
          Bool.not(support_feedback_blocked),
          Bool.and(
            Bool.not(in_grace_period),
            Bool.and(
              Bool.not(fullscreen),
              Bool.and(Bool.not(meeting_recording), Bool.not(relay_focused))
            )
          )
        )
      )

# 5. Delegated chat permission cap (`proactiveDelegatePermission` in src/shared/proactive.ts).
# Untrusted screenshot-derived prompts NEVER receive `Auto` approvals and NEVER write directly
# to the user's live working tree.
type DelegatePlan is Data:
  DelegatePlan{perm: P.Permission, approvals: P.ApprovalPolicy, isolated_worktree: Bool}

def proactive_delegate_permission(
  needs_write: Bool,
  has_safe_folder: Bool,
  edit_allowed: Bool
) -> DelegatePlan:
  match needs_write has_safe_folder edit_allowed:
    case True{} True{} True{}:
      DelegatePlan{P.Edit{}, P.Ask{}, True{}}
    case _ _ _:
      DelegatePlan{P.ReadOnly{}, P.Deny{}, False{}}

def delegate_uses_auto_approvals(plan: DelegatePlan) -> Bool:
  match plan:
    case DelegatePlan{_ a _}:
      match a:
        case P.Auto{}:
          True{}
        case _:
          False{}

def delegate_writes_live_folder(plan: DelegatePlan) -> Bool:
  match plan:
    case DelegatePlan{p _ iso}:
      match p iso:
        case P.ReadOnly{} _:
          False{}
        case _ True{}:
          False{}
        case _ False{}:
          True{}

# 6. Implicit-feedback preference digest governance (`proactiveMemory.ts` -> `LongTermMemory`).
# Every global preference proposed from proactive feedback ALWAYS enters `pending` for user review.
def proactive_memory_needs_review(review_on: Bool) -> Bool:
  F.memory_needs_review(F.MemActorLead{}, F.ScopeEverywhere{}, review_on, False{})

# 7. Capture host selection & parity (`resolveCaptureHost`, `proactiveHostSupportsToast`, `proactiveHostCanCapture`).
# Electron desktop host always takes precedence over standalone OS-native capture; `HostNone` never captures;
# standalone `HostNative` obeys the exact same `proactive_capture_gate` and never spawns Electron floating toasts.
type CaptureHost is Data:
  HostDesktop{}
  HostNative{}
  HostNone{}

def resolve_capture_host(has_desktop: Bool, native_gui_available: Bool) -> CaptureHost:
  match has_desktop native_gui_available:
    case True{} _:
      HostDesktop{}
    case False{} True{}:
      HostNative{}
    case False{} False{}:
      HostNone{}

def proactive_host_supports_toast(host: CaptureHost) -> Bool:
  match host:
    case HostDesktop{}:
      True{}
    case HostNative{}:
      False{}
    case HostNone{}:
      False{}

def proactive_host_can_capture(
  host: CaptureHost,
  mode: ProactiveMode,
  trigger: CaptureTrigger,
  paused: Bool,
  host_idle_or_asleep: Bool,
  meeting_recording: Bool,
  wayland_ambient: Bool,
  permission_ok: Bool,
  window_excluded: Bool
) -> Bool:
  match host:
    case HostNone{}:
      False{}
    case HostDesktop{}:
      proactive_capture_gate(mode, trigger, paused, host_idle_or_asleep, meeting_recording, wayland_ambient, permission_ok, window_excluded)
    case HostNative{}:
      proactive_capture_gate(mode, trigger, paused, host_idle_or_asleep, meeting_recording, wayland_ambient, permission_ok, window_excluded)
