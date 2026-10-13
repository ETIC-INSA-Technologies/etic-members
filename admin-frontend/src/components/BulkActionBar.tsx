import { useEffect, useId } from "react";
import type { ReactNode } from "react";
import { Button } from "./Button";
import { CloseIcon } from "./Icons";

interface BulkActionBarProps {
  /** Number of selected rows; the bar hides itself when this is 0. */
  count: number;
  /** Summary next to the count, e.g. « fichiers sélectionnés » — the caller owns the wording
   * so it can handle gender/plural agreement. The count itself is rendered by the bar. */
  label: ReactNode;
  onClear: () => void;
  clearLabel?: string;
  /** The bulk action controls — `size="sm"` buttons (resolve, delete, …), optionally preceded
   * by a field choosing what the action applies (`.bulk-bar-field`, ex. the import's position). */
  children: ReactNode;
}

/** A keypress aimed at a field, or made while a dialog is open, is not for the bar. */
function escapeBelongsElsewhere(event: KeyboardEvent): boolean {
  if (event.defaultPrevented) return true;
  if (document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]')) return true;
  const target = event.target;
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) &&
    !(target instanceof HTMLInputElement && target.type === "checkbox")
  );
}

/**
 * Floating toolbar shown while table rows are selected: the count, the bulk actions and a way
 * out. Render it once, at the end of the page — it is `position: sticky` to the bottom of the
 * viewport, so it stays in reach above a long table without ever pushing the table down (no
 * layout shift when the first box is ticked), and settles below the pagination at the end.
 *
 * Échap clears the selection, unless the key is meant for a field or an open dialog/menu.
 */
export function BulkActionBar({
  count,
  label,
  onClear,
  clearLabel = "Annuler",
  children,
}: BulkActionBarProps) {
  const labelId = useId();
  const visible = count > 0;

  useEffect(() => {
    if (!visible) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || escapeBelongsElsewhere(event)) return;
      onClear();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [visible, onClear]);

  return (
    <>
      {/* Kept mounted even when empty: a live region inserted together with its text is not
          reliably announced, so the first ticked box would go unheard. */}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {visible ? (
          <>
            {count} {label}
          </>
        ) : null}
      </div>
      {visible ? (
        <div className="bulk-bar-dock">
          <div className="bulk-bar" role="toolbar" aria-labelledby={labelId}>
            <span className="bulk-bar-summary" id={labelId}>
              <span className="bulk-bar-count">{count}</span>{" "}
              {/* The space keeps « 3 fichiers » apart in the toolbar's accessible name; the
                  flex layout drops it visually. */}
              <span className="bulk-bar-label">{label}</span>
            </span>
            <span className="bulk-bar-divider" aria-hidden="true" />
            <div className="bulk-bar-actions">{children}</div>
            <Button
              className="btn-icon bulk-bar-clear"
              variant="ghost"
              size="sm"
              onClick={onClear}
              title={`${clearLabel} (Échap)`}
              aria-keyshortcuts="Escape"
            >
              <CloseIcon size={14} />
              {clearLabel}
            </Button>
          </div>
        </div>
      ) : null}
    </>
  );
}
