import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { closeStep } from '../dialogs';
import { useT } from '../i18n';
import { useDialog } from './useDialog';
import '../dialogs.css';

/**
 * The question every dialog asks before it closes on what the user typed (design §11): discard it, or
 * keep editing. It opens over the dialog (only it takes keys then); Escape, a click beside it and Keep
 * editing go back to what was typed.
 */
export function DiscardConfirm({ onDiscard, onKeep }: { onDiscard: () => void; onKeep: () => void }) {
  const d = useT().dialogs;
  const ref = useRef<HTMLDivElement>(null);
  const title = useId();
  const body = useId();
  useDialog(ref, onKeep);
  return createPortal(
    // A click here never reaches what it was opened from (a portal's events go up the React tree).
    <div
      className="modal-scrim relay-dialog-scrim discard-scrim"
      onClick={(e) => {
        e.stopPropagation();
        onKeep();
      }}
    >
      <div
        ref={ref}
        className="modal relay-dialog discard-confirm"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={title}
        aria-describedby={body}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="relay-dialog-head">
          <h2 id={title}>{d.discardTitle}</h2>
        </header>
        <div className="relay-dialog-body">
          <p id={body}>{d.discardBody}</p>
        </div>
        <footer className="relay-dialog-foot">
          {/* The safe answer takes the focus: a quick Enter keeps what was typed. */}
          <button type="button" className="ghost" data-autofocus onClick={onKeep}>
            {d.keepEditing}
          </button>
          <button type="button" className="primary relay-dialog-primary" onClick={onDiscard}>
            {d.discard}
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Closing a dialog that may hold what the user typed: `requestClose` closes it at once, or, while
 * `dirty`, asks first (`confirm`, to render beside the dialog, not inside it). Kept editing, the focus goes
 * back to the field last typed in.
 */
export function useDiscardGuard(
  dialog: RefObject<HTMLElement | null>,
  dirty: boolean,
  onClose: () => void,
): { requestClose: () => void; confirm: ReactNode } {
  const [asking, setAsking] = useState(false);
  const last = useRef<HTMLElement | null>(null);
  const asked = useRef(false);
  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    const typed = (e: FocusEvent) => {
      if (e.target instanceof HTMLElement && e.target.matches('input, textarea, select, [contenteditable="true"]')) last.current = e.target;
    };
    el.addEventListener('focusin', typed);
    return () => el.removeEventListener('focusin', typed);
  }, [dialog]);
  // Back from the question (its own dialog gave the focus back to where it was, maybe outside this one).
  useEffect(() => {
    if (asking) {
      asked.current = true;
      return;
    }
    if (!asked.current) return;
    asked.current = false;
    const el = dialog.current;
    if (el && !el.contains(document.activeElement)) (last.current?.isConnected ? last.current : el).focus();
  }, [asking, dialog]);

  const requestClose = () => {
    const step = closeStep(dirty, asking);
    if (step === 'close') onClose();
    else if (step === 'ask') setAsking(true);
  };
  const confirm = asking ? (
    <DiscardConfirm
      onDiscard={() => {
        setAsking(false);
        onClose();
      }}
      onKeep={() => setAsking(false)}
    />
  ) : null;
  return { requestClose, confirm };
}
