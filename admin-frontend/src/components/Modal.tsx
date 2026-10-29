import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { CloseIcon } from "./Icons";

interface ModalProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  /** Extra class on the dialog, e.g. `modal-wide` for media previews. */
  className?: string;
}

/**
 * Everything that can be reached with Tab. `[tabindex="-1"]` is excluded on purpose: it is
 * what makes the panel itself focusable without being a stop in the tab order.
 */
const TABBABLE = [
  "a[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

/**
 * Open dialogs. A dialog can open another one (the photo crop dialog over the profile
 * completion dialog): only the top one may answer Escape and trap Tab, otherwise a single
 * Escape would close both.
 */
const openPanels = new Set<HTMLDivElement>();
/** `body`'s overflow before the first dialog opened, put back when the last one closes. */
let overflowBeforeModals = "";

/**
 * The top dialog is the last one in document order: a dialog nested in another comes after
 * it, and so does one portalled to the end of `<body>`. Mount order would not do — effects
 * run child first when both mount together.
 */
function isTopPanel(element: HTMLDivElement): boolean {
  for (const other of openPanels) {
    if (other !== element && element.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING) {
      return false;
    }
  }
  return true;
}

export function Modal({ title, onClose, children, footer, className }: ModalProps) {
  const panel = useRef<HTMLDivElement>(null);

  // Opening a dialog takes over the page: the background must not scroll behind it, and the
  // keyboard must land inside it. Runs once — callers mount and unmount the Modal itself.
  useEffect(() => {
    // Captured before we move the focus: this is the control that opened the dialog.
    const opener = document.activeElement;
    const element = panel.current;
    // The first dialog locks the page and the last one to close unlocks it, whatever the
    // order nested dialogs close in.
    if (openPanels.size === 0) {
      overflowBeforeModals = document.body.style.overflow;
      document.body.style.overflow = "hidden";
    }
    if (element) openPanels.add(element);
    // The panel, not the first field: FormModal (and any other caller) focuses a control of
    // its own afterwards if it has a better one — a child effect runs before its parent's.
    element?.focus();
    return () => {
      if (element) openPanels.delete(element);
      if (openPanels.size === 0) document.body.style.overflow = overflowBeforeModals;
      // Back to where the user was. Skipped if that control is gone with the row or page it
      // belonged to, in which case focusing it would do nothing anyway.
      if (opener instanceof HTMLElement && document.contains(opener)) opener.focus();
    };
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!panel.current || !isTopPanel(panel.current)) return;
      if (event.key === "Escape") {
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      // Tab must not walk out into the page behind the overlay: it loops inside the dialog.
      const items = Array.from(panel.current.querySelectorAll<HTMLElement>(TABBABLE)).filter(
        (item) => !item.hasAttribute("hidden"),
      );
      if (items.length === 0) {
        event.preventDefault();
        panel.current.focus();
        return;
      }
      // -1 covers both the panel itself (focused at opening) and any focus that leaked out.
      const current = items.indexOf(document.activeElement as HTMLElement);
      if (event.shiftKey) {
        if (current <= 0) {
          event.preventDefault();
          items[items.length - 1].focus();
        }
      } else if (current === -1 || current === items.length - 1) {
        event.preventDefault();
        items[0].focus();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={panel}
        className={`modal${className ? ` ${className}` : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
      >
        <div className="modal-header">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" aria-label="Fermer" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-footer">{footer}</div> : null}
      </div>
    </div>
  );
}
