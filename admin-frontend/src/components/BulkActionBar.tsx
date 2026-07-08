import type { ReactNode } from "react";
import { Button } from "./Button";

interface BulkActionBarProps {
  /** Number of selected rows; the bar hides itself when this is 0. */
  count: number;
  /** Left-hand summary, e.g. "3 fichiers sélectionnés" (the caller owns the wording
   * so it can handle gender/plural agreement). */
  label: ReactNode;
  onClear: () => void;
  clearLabel?: string;
  /** The bulk action button(s) — resolve, delete, … */
  children: ReactNode;
}

/**
 * Contextual bar shown above a table when rows are selected, holding a summary and
 * one or more bulk-action buttons plus a "clear selection" button.
 */
export function BulkActionBar({
  count,
  label,
  onClear,
  clearLabel = "Annuler",
  children,
}: BulkActionBarProps) {
  if (count <= 0) return null;
  return (
    <div className="bulk-bar">
      <span>{label}</span>
      {children}
      <Button size="sm" onClick={onClear}>
        {clearLabel}
      </Button>
    </div>
  );
}
