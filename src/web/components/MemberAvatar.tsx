import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import {
  avatarAnimationFor,
  avatarSpeciesFor,
  avatarSrc,
  memberAvatarShown,
  memberProfileClickable,
  resolveAvatarOutfit,
} from '../../shared/avatar';
import { providerLabel, type AvatarOutfit, type Provider, type ProviderStatus } from '../../shared/types';
import { api } from '../api';
import { avatarStorage, memberAvatarsPref, saveMemberAvatarsPref, subscribeMemberAvatars } from '../avatars';
import { useT } from '../i18n';
import { initials, providerColor } from '../util';
import { DialogShell } from './DialogShell';

export interface MemberProfileTarget {
  provider: Provider;
  name: string;
  role?: string;
  isLead?: boolean;
  /** Optional model / effort summary shown as a subtle badge in the dialog. */
  modelSummary?: string;
  /** Optional permission cap label (e.g. "Read-only"). */
  permissionLabel?: string;
  /** Optional custom provider statuses for resolving custom ACP harness labels. */
  providers?: readonly ProviderStatus[];
}

interface MemberAvatarContextValue {
  enabled: boolean;
  openProfile: (target: MemberProfileTarget) => void;
}

const MemberAvatarContext = createContext<MemberAvatarContextValue>({
  enabled: true,
  openProfile: () => {},
});

/** Whether member character avatars are enabled (default `true`, synced with `GET /api/settings` & Settings toggle). */
export function useMemberAvatars(): boolean {
  return useContext(MemberAvatarContext).enabled;
}

/** Open the member character profile modal when `memberAvatars` is enabled. */
export function useOpenMemberProfile(): (target: MemberProfileTarget) => void {
  return useContext(MemberAvatarContext).openProfile;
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

  return (
    <MemberAvatarContext.Provider value={{ enabled, openProfile }}>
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
      aria-hidden="true"
    >
      <img src={src} alt="" draggable={false} decoding="async" onError={() => setBroken(true)} />
    </span>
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
  const enabled = useMemberAvatars();
  const openProfile = useOpenMemberProfile();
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

  return (
    <button
      type="button"
      className={`member-identity-btn ${className}`.trim()}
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
 * and full role/identity description.
 */
export function MemberProfileModal({ target, onClose }: { target: MemberProfileTarget; onClose: () => void }) {
  const t = useT();
  const species = avatarSpeciesFor(target.provider);
  const outfit = resolveAvatarOutfit({ name: target.name, role: target.role, isLead: target.isLead });
  const displayName = target.isLead ? target.name : `@${target.name}`;
  const cliName = providerLabel(target.provider, target.providers);
  const roleText = target.role?.trim() || (target.isLead ? t.avatars.leadDescription : t.chat.noRole);

  return (
    <DialogShell title={displayName} onClose={onClose} portal className="member-profile-dialog">
      <div className="member-profile" style={{ ['--accent' as string]: providerColor(target.provider) }}>
        <div className="member-profile-stage">
          <div className="member-profile-aura" aria-hidden="true" />
          <MemberAvatar
            provider={target.provider}
            name={target.name}
            role={target.role}
            isLead={target.isLead}
            outfit={outfit}
            size="xl"
            animated
            forceShow
          />
        </div>

        <div className="member-profile-meta">
          <div className="member-profile-badges">
            <span className="provider-tag">{cliName}</span>
            <span className="badge">{t.avatars.outfits[outfit]}</span>
            <span className="badge">{t.avatars.species[species]}</span>
            {target.modelSummary && <span className="badge">{target.modelSummary}</span>}
            {target.permissionLabel && <span className="badge">{target.permissionLabel}</span>}
          </div>
        </div>

        <section className="member-profile-role" aria-label={t.avatars.roleHeading}>
          <h3>{t.avatars.roleHeading}</h3>
          <p className={target.role?.trim() || target.isLead ? '' : 'muted'}>{roleText}</p>
        </section>
      </div>
    </DialogShell>
  );
}
