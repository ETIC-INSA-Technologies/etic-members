import type { ReactNode } from "react";

interface RowActionsProps {
  children: ReactNode;
}

/**
 * Trailing table cell holding a row's action buttons (Supprimer, Détails, …).
 *
 * Standardises what used to be written three different ways across the list
 * pages: it renders the `<td>`, right-aligns and never wraps the buttons (via
 * `.row-actions`), and swallows the click so the buttons can never trigger a
 * clickable row's own navigation/expansion — making per-button or per-cell
 * `stopPropagation` calls unnecessary.
 */
export function RowActions({ children }: RowActionsProps) {
  return (
    <td className="row-actions" onClick={(e) => e.stopPropagation()}>
      <div className="row-actions-inner">{children}</div>
    </td>
  );
}
