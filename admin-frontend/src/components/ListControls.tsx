import type { ReactNode } from "react";
import { PAGE_SIZE_OPTIONS } from "../hooks/usePagination";
import { useIsMobile } from "../hooks/useIsMobile";

interface ListControlsProps {
  /** Total number of matching items across all pages. */
  total: number;
  /** Offset of the current page (0-based index of its first item). */
  offset: number;
  /** Number of items actually rendered on the current page. */
  count: number;
  pageSize: number;
  onPageSizeChange: (size: number) => void;
  /** Filters rendered at the far left, before the item count (e.g. an app filter). */
  filters?: ReactNode;
  /** Extra controls rendered on the right, just after the page-size selector
   * (e.g. the member list's column picker). */
  children?: ReactNode;
  /** How many filters currently narrow the list. Passing it opts the page in to folding its
   * filters behind a « Filtres (n) » button on mobile, where they would otherwise stack as
   * several full-width rows above the first result. Desktop is unchanged. */
  activeFilterCount?: number;
}

/**
 * The header shown above a paginated table: on the left, how many items match and
 * which slice is on screen; on the right, an adjustable page size followed by any
 * page-specific controls passed as children.
 */
export function ListControls({
  total,
  offset,
  count,
  pageSize,
  onPageSizeChange,
  filters,
  children,
  activeFilterCount,
}: ListControlsProps) {
  const isMobile = useIsMobile();
  const from = count === 0 ? 0 : offset + 1;
  const to = offset + count;

  return (
    <div className="list-controls">
      <div className="list-controls-left">
      {filters && isMobile && activeFilterCount !== undefined ? (
        <details className="filters-disclosure">
          <summary className="btn">
            Filtres{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}
          </summary>
          <div className="list-filters">{filters}</div>
        </details>
      ) : filters ? (
        <div className="list-filters">{filters}</div>
      ) : null}
      <span className="list-count">
        <strong>{total.toLocaleString("fr-FR")}</strong> élément{total > 1 ? "s" : ""}
        {count > 0 ? (
          <span className="text-muted">
            {" "}
            · {from.toLocaleString("fr-FR")}–{to.toLocaleString("fr-FR")} affiché
            {to - from > 0 ? "s" : ""}
          </span>
        ) : null}
      </span>
      </div>
      <div className="list-controls-actions">
        <label className="page-size">
          <span className="text-muted">Par page</span>
          <select name="page-size" value={pageSize} onChange={(e) => onPageSizeChange(Number(e.target.value))}>
            {PAGE_SIZE_OPTIONS.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        {children}
      </div>
    </div>
  );
}
