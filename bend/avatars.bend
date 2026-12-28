import Base

# Formal model of member cartoon character avatars (`src/shared/avatar.ts`, `src/web/avatars.ts`,
# `SettingsStore.memberAvatars`):
# - Feature default & persistence (`member_avatars_enabled`): enabled by default unless turned off
#   in Settings -> Members -> Available members or by `RELAY_MEMBER_AVATARS=off`; explicit saved
#   setting always wins over the environment default.
# - Rendering & clickability (`member_avatar_shown`, `member_profile_clickable`): when disabled,
#   avatars revert to classic colored initial circles and clicking role names / avatars never opens
#   the character profile modal.
# - Outfit selection (`resolved_outfit_class`): lead member always wears the lead costume; keyword
#   matches pick the matched role costume; plain unroled brand members keep the default base art;
#   custom roles without keyword hits deterministically receive a non-default role costume.
# - Reduced motion (`modal_animation_active`): profile modal idle animation is disabled whenever
#   the feature is off or the user prefers reduced motion.
# - Shared pages (`shared_member_profile_linked`): a member avatar or role name on a shared page
#   becomes a `#member-profile-*` modal link iff avatars are enabled, a profile target is resolved,
#   and the element is not already nested inside another link.
# - Profile modal scroll region (`profile_region_scrolls_y`): only the role/identity content body
#   scrolls vertically; the dialog title, character stage, badges, and role heading stay fixed.

type SettingChoice is Data:
  SettingUnset{}
  SettingOn{}
  SettingOff{}

type OutfitClass is Data:
  OutfitDefault{}
  OutfitLead{}
  OutfitMatched{}
  OutfitRoleFallback{}

type SpeciesClass is Data:
  SpeciesBuiltin{}
  SpeciesCustomAcp{}

type ProfileRegion is Data:
  RegionHeader{}
  RegionStage{}
  RegionMeta{}
  RegionRoleHeading{}
  RegionRoleBody{}

# Whether `SettingsStore.memberAvatars` is enabled given env `RELAY_MEMBER_AVATARS=off` and saved DB state.
def member_avatars_enabled(env_off: Bool, saved: SettingChoice) -> Bool:
  match saved:
    case SettingUnset{}:
      Bool.not(env_off)
    case SettingOn{}:
      True{}
    case SettingOff{}:
      False{}

# Whether cartoon character avatars are rendered instead of classic initial circles.
def member_avatar_shown(enabled: Bool) -> Bool:
  enabled

# Whether clicking a member's avatar or role name opens the character profile modal.
def member_profile_clickable(enabled: Bool, interactive: Bool) -> Bool:
  Bool.and(enabled, interactive)

# Whether the character profile modal runs idle CSS animations.
def modal_animation_active(enabled: Bool, reduced_motion: Bool) -> Bool:
  Bool.and(enabled, Bool.not(reduced_motion))

# Which species bucket a provider resolves to (`avatarSpeciesFor`).
def species_for_provider(is_builtin: Bool) -> SpeciesClass:
  match is_builtin:
    case True{}:
      SpeciesBuiltin{}
    case False{}:
      SpeciesCustomAcp{}

def plain_or_fallback(plain_member: Bool) -> OutfitClass:
  match plain_member:
    case True{}:
      OutfitDefault{}
    case False{}:
      OutfitRoleFallback{}

def non_lead_outfit(has_match: Bool, plain_member: Bool) -> OutfitClass:
  match has_match:
    case True{}:
      OutfitMatched{}
    case False{}:
      plain_or_fallback(plain_member)

# Classification of `resolveAvatarOutfit` outcome.
def resolved_outfit_class(is_lead: Bool, has_match: Bool, plain_member: Bool) -> OutfitClass:
  match is_lead:
    case True{}:
      OutfitLead{}
    case False{}:
      non_lead_outfit(has_match, plain_member)

# Whether a member avatar or role name on a shared page becomes a `#member-profile-*` modal link.
def shared_member_profile_linked(enabled: Bool, has_profile: Bool, inside_link: Bool) -> Bool:
  Bool.and(enabled, Bool.and(has_profile, Bool.not(inside_link)))

# Whether a structural region of the member profile modal scrolls on the y-axis.
def profile_region_scrolls_y(region: ProfileRegion) -> Bool:
  match region:
    case RegionHeader{}:
      False{}
    case RegionStage{}:
      False{}
    case RegionMeta{}:
      False{}
    case RegionRoleHeading{}:
      False{}
    case RegionRoleBody{}:
      True{}
