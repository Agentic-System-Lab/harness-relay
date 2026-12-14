import { useId, useRef, type HTMLAttributes, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useT } from '../i18n';
import { useDiscardGuard } from './DiscardConfirm';
import { useDialog } from './useDialog';
import '../dialogs.css';

interface Props {
  /** One sentence for what this does (the dialog's name too). */
  title: string;
  /** Escape, Close, a click beside it, Cancel: asked first while `dirty`. */
  onClose: () => void;
  /** Closing now would lose what the user typed: it asks first (DiscardConfirm). */
  dirty?: boolean;
  /** Closing waits (something under way must finish first). */
  closeDisabled?: boolean;
  /** 560 wide on a desktop, for a dialog with more fields; else 480. */
  wide?: boolean;
  className?: string;
  /** The buttons at the bottom, given how to close: the secondary first (left), the primary last (right). */
  footer?: (close: () => void) => ReactNode;
  /** Rendered on the page's body: for a dialog opened from something a transform moves (the phone's sidebar). */
  portal?: boolean;
  /** Skip returning focus to the opener on unmount when set to `false` (e.g. closing to navigate to a chosen chat). */
  restoreFocus?: RefObject<boolean>;
  /** More on the dialog itself (pasting, dropping files). */
  dialogProps?: HTMLAttributes<HTMLDivElement>;
  children: ReactNode;
}

/**
 * A dialog as the design has them (§10.1): its title (h2), then its body (a paragraph of what it does,
 * the fields it needs, its result), then a row of buttons. 480 or 560 wide on a desktop; on a phone a
 * panel from the bottom, at most 90% high, its title bar and Close staying while the rest scrolls.
 * Focus goes to the element marked `data-autofocus` (its first field, or its main button), Escape and a
 * click beside it close it, and with something typed it asks first.
 */
export function DialogShell({
  title,
  onClose,
  dirty = false,
  closeDisabled,
  wide,
  className = '',
  footer,
  portal,
  restoreFocus,
  dialogProps,
  children,
}: Props) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const heading = useId();
  const { requestClose, confirm } = useDiscardGuard(ref, dirty, onClose);
  const close = () => {
    if (!closeDisabled) requestClose();
  };
  useDialog(ref, close, true, restoreFocus);
  const shown = (
    <>
      <div className="modal-scrim relay-dialog-scrim" onClick={close}>
        <div
          ref={ref}
          {...dialogProps}
          className={`modal relay-dialog ${wide ? 'wide' : ''} ${className}`}
          role="dialog"
          aria-modal="true"
          aria-labelledby={heading}
          tabIndex={-1}
          onClick={(e) => e.stopPropagation()}
        >
          <header className="relay-dialog-head">
            <h2 id={heading}>{title}</h2>
            <DialogClose disabled={closeDisabled} onClick={close} />
          </header>
          <div className="relay-dialog-body">{children}</div>
          {footer && <footer className="relay-dialog-foot">{footer(close)}</footer>}
        </div>
      </div>
      {confirm}
    </>
  );
  return portal ? createPortal(shown, document.body) : shown;
}

/**
 * Close, in words at the top right of every dialog (design 10.1): the frame's own, and the one the dialogs
 * not on the frame yet show in their heading. `label` names it for a screen reader where the dialog's
 * heading does not say what closes (the tour).
 */
export function DialogClose({ onClick, disabled, label }: { onClick: () => void; disabled?: boolean; label?: string }) {
  const t = useT();
  return (
    <button type="button" className="ghost small-button relay-dialog-close" disabled={disabled} onClick={onClick} aria-label={label}>
      {t.common.close}
    </button>
  );
}
