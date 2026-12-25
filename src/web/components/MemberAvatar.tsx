import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  avatarAnimationFor,
  avatarSpeciesFor,
  avatarSrc,
  memberAvatarShown,
  memberProfileClickable,
  resolveAvatarOutfit,
} from '../../shared/avatar';
import type { AvatarOutfit, Provider, ProviderStatus } from '../../shared/types';
import { api } from '../api';
import {
  avatarStorage,
  memberAvatarsPref,
  memberProfileIdFor,
  resolveMemberProfileView,
  saveMemberAvatarsPref,
  subscribeMemberAvatars,
  type MemberProfileTarget,
} from '../avatars';
import { useT } from '../i18n';
import { initials } from '../util';
import { DialogShell } from './DialogShell';

export type { MemberProfileTarget };

const MAX_REGISTERED_PROFILES = 400;

interface MemberAvatarContextValue {
  enabled: boolean;
  providers?: readonly ProviderStatus[];
  openProfile: (target: MemberProfileTarget) => void;
  registerProfile: (target: MemberProfileTarget) => string;
  lookupProfile: (id: string) => MemberProfileTarget | undefined;
}

const MemberAvatarContext = createContext<MemberAvatarContextValue>({
  enabled: true,
  openProfile: () => {},
  registerProfile: (target) => memberProfileIdFor(target),
  lookupProfile: () => undefined,
});

/** Whether member character avatars are enabled (default `true`, synced with `GET /api/settings` & Settings toggle). */
export function useMemberAvatars(): boolean {
  return useContext(MemberAvatarContext).enabled;
}

/** Open the member character profile modal when `memberAvatars` is enabled. */
export function useOpenMemberProfile(): (target: MemberProfileTarget) => void {
  return useContext(MemberAvatarContext).openProfile;
}

/** Look up a previously rendered clickable member's profile target by its `data-member-profile` id (used by `sharePage`). */
export function useLookupMemberProfile(): (id: string) => MemberProfileTarget | undefined {
  return useContext(MemberAvatarContext).lookupProfile;
}

/** Provider statuses known to `MemberProfileProvider` (for resolving custom ACP labels). */
export function useMemberProviders(): readonly ProviderStatus[] | undefined {
  return useContext(MemberAvatarContext).providers;
}

/**
 * Root provider that keeps `memberAvatars` synced with `GET /api/settings`, localStorage, and live
 * toggles from Settings → Members → Available members, and renders the clickable `MemberProfileModal`.
 */
export function MemberProfileProvider({
  signedIn,
  providers,
  children,
}: {
  signedIn?: boolean;
  providers?: ProviderStatus[];
  children: ReactNode;
}) {
  const [enabled, setEnabled] = useState<boolean>(() => memberAvatarsPref(avatarStorage()));
  const [profile, setProfile] = useState<MemberProfileTarget | null>(null);
  const profilesRef = useRef<Map<string, MemberProfileTarget>>(new Map());

  useEffect(() => subscribeMemberAvatars((on) => setEnabled(on)), []);

  useEffect(() => {
    if (signedIn === false) return;
    let alive = true;
    api
      .getSettings()
      .then((s) => {
        if (!alive) return;
        setEnabled(s.memberAvatars);
        saveMemberAvatarsPref(avatarStorage(), s.memberAvatars);
      })
      .catch(() => {
        // Keep cached/default state until settings can be fetched.
      });
    return () => {
      alive = false;
    };
  }, [signedIn]);

  // Closing the feature in Settings immediately closes any open character modal too.
  useEffect(() => {
    if (!enabled) setProfile(null);
  }, [enabled]);

  const openProfile = useCallback(
    (target: MemberProfileTarget) => {
      if (!memberProfileClickable(enabled, true)) return;
      setProfile(target);
    },
    [enabled],
  );

  const registerProfile = useCallback(
    (target: MemberProfileTarget) => {
      const resolved = target.providers ? target : providers ? { ...target, providers } : target;
      const id = memberProfileIdFor(resolved);
      const map = profilesRef.current;
      if (map.has(id)) {
        map.delete(id);
      } else if (map.size >= MAX_REGISTERED_PROFILES) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
      }
      map.set(id, resolved);
      return id;
    },
    [providers],
  );

  const lookupProfile = useCallback((id: string) => profilesRef.current.get(id), []);

  const contextValue = useMemo<MemberAvatarContextValue>(
    () => ({ enabled, providers, openProfile, registerProfile, lookupProfile }),
    [enabled, providers, openProfile, registerProfile, lookupProfile],
  );

  return (
    <MemberAvatarContext.Provider value={contextValue}>
      {children}
      {enabled && profile && (
        <MemberProfileModal target={{ ...profile, providers: profile.providers ?? providers }} onClose={() => setProfile(null)} />
      )}
    </MemberAvatarContext.Provider>
  );
}

export type AvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

interface MemberAvatarProps {
  provider: Provider;
  name: string;
  role?: string;
  isLead?: boolean;
  /** Override the resolved outfit (e.g. `'default'` in Settings member rows). */
  outfit?: AvatarOutfit;
  size?: AvatarSize;
  /** Run idle CSS animation (used inside the profile modal). */
  animated?: boolean;
  className?: string;
  /** Force character rendering regardless of user setting (unused in normal UI, kept for tests/previews). */
  forceShow?: boolean;
}

/**
 * Renders either the member's illustrated character avatar dressed for its current role (when
 * `memberAvatars` is enabled) or the classic colored initial circle (when turned off).
 */
export function MemberAvatar({
  provider,
  name,
  role,
  isLead,
  outfit,
  size = 'md',
  animated = false,
  className = '',
  forceShow,
}: MemberAvatarProps) {
  const enabled = useMemberAvatars();
  const showCharacter = forceShow ?? memberAvatarShown(enabled);
  const [broken, setBroken] = useState(false);

  const species = avatarSpeciesFor(provider);
  const resolvedOutfit = outfit ?? resolveAvatarOutfit({ name, role, isLead });
  const src = avatarSrc(species, resolvedOutfit);

  useEffect(() => {
    setBroken(false);
  }, [src]);

  const sizeClass = size === 'md' ? '' : size;

  if (!showCharacter || broken) {
    return (
      <span className={`avatar ${sizeClass} ${className}`.trim()} aria-hidden="true">
        {initials(name)}
      </span>
    );
  }

  const animClass = animated ? `avatar-anim-${avatarAnimationFor(resolvedOutfit)}` : '';

  return (
    <span
      className={`avatar avatar-character ${sizeClass} ${animClass} ${className}`.trim()}
      data-avatar-species={species}
      data-avatar-outfit={resolvedOutfit}
      data-avatar-initials={initials(name)}
      aria-hidden="true"
    >
      <img src={src} alt="" draggable={false} decoding="async" onError={() => setBroken(true)} />
    </span>
  );
}

interface MemberAvatarButtonProps {
  target: MemberProfileTarget;
  size?: AvatarSize;
  className?: string;
  avatarClassName?: string;
  interactive?: boolean;
}

/**
 * Clickable character avatar button (used beside agent replies, team intro cards, and side follow-up headers).
 * Falls back to a static avatar when `memberAvatars` is disabled. Stamps `data-member-profile` when
 * clickable so `sharePage()` can link it to the matching zero-JS `:target` profile modal.
 */
export function MemberAvatarButton({
  target,
  size = 'md',
  className = '',
  avatarClassName = '',
  interactive = true,
}: MemberAvatarButtonProps) {
  const t = useT();
  const { enabled, openProfile, registerProfile } = useContext(MemberAvatarContext);
  const clickable = memberProfileClickable(enabled, interactive);
  const displayName = target.isLead ? target.name : `@${target.name}`;
  const avatar = (
    <MemberAvatar
      provider={target.provider}
      name={target.name}
      role={target.role}
      isLead={target.isLead}
      size={size}
      className={avatarClassName}
    />
  );

  if (!clickable) return avatar;

  const profileId = registerProfile(target);
  const label = t.avatars.inspectMember(displayName);
  return (
    <button
      type="button"
      className={`msg-avatar-btn ${className}`.trim()}
      data-member-profile={profileId}
      aria-haspopup="dialog"
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        openProfile(target);
      }}
    >
      {avatar}
    </button>
  );
}

interface MemberIdentityProps {
  target: MemberProfileTarget;
  /** Show `@` before the name (default `true` for normal members, `false` for lead). */
  at?: boolean;
  /** Avatar size inside the identity button. */
  size?: AvatarSize;
  /** Render the avatar alongside the name inside the same clickable target (default `true`). */
  showAvatar?: boolean;
  /** Extra content rendered inside the identity wrapper after the name (e.g. capped permission note in a header chip). */
  after?: ReactNode;
  className?: string;
  /** Text element style: `'strong'` (message header, intro card) or `'b'` (status row) or `'span'` (chip). */
  as?: 'strong' | 'b' | 'span';
  /** Disable clicking even when `memberAvatars` is enabled (e.g. inside a drag/edit row). */
  interactive?: boolean;
  title?: string;
}

/**
 * Combines a member's character avatar + role name into a single accessible clickable trigger that
 * opens `MemberProfileModal` when `memberAvatars` is enabled. When turned off, falls back to the
 * classic non-clickable initial circle and static role name.
 */
export function MemberIdentity({
  target,
  at = !target.isLead,
  size = 'sm',
  showAvatar = true,
  after,
  className = '',
  as = 'strong',
  interactive = true,
  title,
}: MemberIdentityProps) {
  const t = useT();
  const { enabled, openProfile, registerProfile } = useContext(MemberAvatarContext);
  const clickable = memberProfileClickable(enabled, interactive);
  const displayName = at ? `@${target.name}` : target.name;

  const label =
    as === 'b' ? (
      <b className="member-identity-name" title={title ?? target.name}>
        {displayName}
      </b>
    ) : as === 'span' ? (
      <span className="member-identity-name">{displayName}</span>
    ) : (
      <strong className="member-identity-name">{displayName}</strong>
    );

  const avatar = showAvatar ? (
    <MemberAvatar provider={target.provider} name={target.name} role={target.role} isLead={target.isLead} size={size} />
  ) : null;

  if (!clickable) {
    return (
      <span className={`member-identity-static ${className}`.trim()} title={title}>
        {avatar}
        {label}
        {after}
      </span>
    );
  }

  const profileId = registerProfile(target);
  return (
    <button
      type="button"
      className={`member-identity-btn ${className}`.trim()}
      data-member-profile={profileId}
      aria-haspopup="dialog"
      aria-label={t.avatars.inspectMember(displayName)}
      title={title ?? t.avatars.inspectMember(displayName)}
      onClick={(e) => {
        e.stopPropagation();
        openProfile(target);
      }}
    >
      {avatar}
      {label}
      {after}
    </button>
  );
}

/**
 * Character profile modal dialog shown when clicking a member's character avatar or role name.
 * Displays the animated character in its current role costume, role name, CLI badge, outfit label,
 * and full role/identity description. Only the role/identity body below scrolls on the y-axis;
 * the dialog title, character stage, badges, and role heading stay fixed.
 */
export function MemberProfileModal({ target, onClose }: { target: MemberProfileTarget; onClose: () => void }) {
  const t = useT();
  const view = resolveMemberProfileView(target, t);

  return (
    <DialogShell title={view.displayName} onClose={onClose} portal className="member-profile-dialog">
      <div className="member-profile" style={{ ['--accent' as string]: view.accent }}>
        <div className="member-profile-stage">
          <div className="member-profile-aura" aria-hidden="true" />
          <MemberAvatar
            provider={view.provider}
            name={target.name}
            role={target.role}
            isLead={target.isLead}
            outfit={view.outfit}
            size="xl"
            animated
            forceShow
          />
        </div>

        <div className="member-profile-meta">
          <div className="member-profile-badges">
            <span className="provider-tag">{view.cliName}</span>
            <span className="badge">{view.outfitLabel}</span>
            <span className="badge">{view.speciesLabel}</span>
            {view.modelSummary && <span className="badge">{view.modelSummary}</span>}
            {view.permissionLabel && <span className="badge">{view.permissionLabel}</span>}
          </div>
        </div>

        <section className="member-profile-role" aria-label={view.roleHeading}>
          <h3>{view.roleHeading}</h3>
          <div className="member-profile-role-body">
            <p className={view.roleMuted ? 'muted' : ''}>{view.roleText}</p>
          </div>
        </section>
      </div>
    </DialogShell>
  );
}
