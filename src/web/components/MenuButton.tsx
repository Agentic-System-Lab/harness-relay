import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useT } from '../i18n';
import { CheckIcon, ChevronIcon } from './icons';

/** One choice of a menu (design 10.6, 10.8): what it does, a line on what it is for, or a list of its own. */
export interface MenuItem {
  key: string;
  label: string;
  icon?: ReactNode;
  /** A second line under the label, on what it is for. */
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  /** Ticked: where the conversation is now (Move to…). */
  checked?: boolean;
  /** A line above it, setting it apart (Delete, last). */
  divider?: boolean;
  /** A list that takes the menu's place (Move to…), with Back first. */
  submenu?: MenuItem[];
  onSelect?: () => void;
}

/**
 * A button that opens a menu: the sidebar's ▾ beside New chat, and each row's ⋯. The menu is drawn over
 * the page (a portal, fixed beside its button: the sidebar's list scrolls and would cut it), below the
 * button or above it where there is no room, and inside the window; it takes the focus, the arrow keys
 * move in it, Escape and a press anywhere else close it, and so does scrolling or resizing.
 */
export function MenuButton({
  label,
  className,
  children,
  items,
  onOpenChange,
  triggerRef,
}: {
  /** The button's name, and the menu's. */
  label: string;
  className?: string;
  /** What the button shows (an icon). */
  children: ReactNode;
  items: MenuItem[];
  onOpenChange?: (open: boolean) => void;
  triggerRef?: RefObject<HTMLButtonElement | null>;
}) {
  const t = useT();
  const ownButton = useRef<HTMLButtonElement>(null);
  const button = triggerRef ?? ownButton;
  const menu = useRef<HTMLDivElement>(null);
  const anchor = useRef<DOMRect | null>(null);
  const [open, setOpen] = useState(false);
  const [sub, setSub] = useState<MenuItem | null>(null);
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);

  const show = (next: boolean) => {
    setOpen(next);
    setSub(null);
    setPlace(null);
    onOpenChange?.(next);
  };
  const close = (focusButton = true) => {
    show(false);
    if (focusButton) button.current?.focus();
  };

  // Placed once drawn (its size known): below the button, else above it; its end at the button's end.
  useLayoutEffect(() => {
    if (!open || !menu.current || !button.current) return;
    const b = button.current.getBoundingClientRect();
    anchor.current = b;
    const m = menu.current.getBoundingClientRect();
    const room = 8;
    const below = b.bottom + 4;
    const top = below + m.height > window.innerHeight - room ? Math.max(room, b.top - 4 - m.height) : below;
    const left = Math.min(Math.max(room, b.right - m.width), window.innerWidth - m.width - room);
    setPlace({ top, left });
  }, [open, sub]);

  // Open and placed, the menu takes the focus (hidden while it is measured, it could not); a press
  // elsewhere, scrolling or resizing closes it.
  const placed = place !== null;
  useEffect(() => {
    if (!open || !placed) return;
    const first = menu.current?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])');
    (first ?? menu.current)?.focus({ preventScroll: true });
  }, [open, sub, placed]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) close(false);
    };
    const moved = (e: Event) => {
      // A scroll elsewhere, or a queued scroll from bringing the button into view before it opened,
      // leaves this menu in place. Close only when scrolling moves its anchor.
      if (menu.current?.contains(e.target as Node)) return;
      const current = button.current?.getBoundingClientRect();
      if (current && (current.top !== anchor.current?.top || current.right !== anchor.current?.right)) close(false);
    };
    const resized = () => close(false);
    document.addEventListener('pointerdown', away);
    document.addEventListener('scroll', moved, true);
    window.addEventListener('resize', resized);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('scroll', moved, true);
      window.removeEventListener('resize', resized);
    };
  }, [open]);

  const pick = (item: MenuItem) => {
    if (item.disabled) return;
    if (item.submenu) {
      setSub(item);
      return;
    }
    close();
    item.onSelect?.();
  };

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const all = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? [])];
    const at = all.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopPropagation();
      if (sub) setSub(null);
      else close();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      all[(at + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus();
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      all[e.key === 'Home' ? 0 : all.length - 1]?.focus();
    } else if (e.key === 'ArrowLeft' && sub) {
      e.preventDefault();
      setSub(null);
    } else if (e.key === 'Tab') {
      close(false);
    }
  };

  const shown: MenuItem[] = sub
    ? [{ key: '__back', label: t.common.back, icon: <ChevronIcon size={14} />, onSelect: () => setSub(null) }, ...(sub.submenu ?? [])]
    : items;

  return (
    <>
      <button
        ref={button}
        type="button"
        className={className}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          // Safari leaves a pointer-pressed button unfocused; Escape comes back to it.
          e.currentTarget.focus();
          show(!open);
        }}
        // A menu button opens its menu from the keyboard's arrows too.
        onKeyDown={(e) => {
          if (open || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
          e.preventDefault();
          show(true);
        }}
      >
        {children}
      </button>
      {open &&
        createPortal(
          <div
            ref={menu}
            className="menu-pop"
            role="menu"
            tabIndex={-1}
            aria-label={sub ? sub.label : label}
            onKeyDown={onMenuKey}
            style={place ? { top: place.top, left: place.left } : { top: 0, left: 0, visibility: 'hidden' }}
          >
            {shown.map((item) => (
              <div key={item.key} className="menu-pop-entry">
                {item.divider && <hr className="menu-pop-divider" />}
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  disabled={item.disabled}
                  aria-haspopup={item.submenu ? 'menu' : undefined}
                  className={`menu-pop-item ${item.danger ? 'danger' : ''} ${item.key === '__back' ? 'back' : ''}`}
                  onClick={() => (item.key === '__back' ? setSub(null) : pick(item))}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowRight' && item.submenu) {
                      e.preventDefault();
                      setSub(item);
                    }
                  }}
                >
                  {item.icon && (
                    <span className="menu-pop-icon" aria-hidden>
                      {item.icon}
                    </span>
                  )}
                  <span className="menu-pop-text">
                    <span className="menu-pop-label">{item.label}</span>
                    {item.hint && <span className="menu-pop-hint">{item.hint}</span>}
                  </span>
                  {item.checked && (
                    <span className="menu-pop-check">
                      <CheckIcon size={14} />
                      <span className="visually-hidden">{t.sidebar.moveCurrent}</span>
                    </span>
                  )}
                  {item.submenu && (
                    <span className="menu-pop-more" aria-hidden>
                      <ChevronIcon size={14} />
                    </span>
                  )}
                </button>
              </div>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
