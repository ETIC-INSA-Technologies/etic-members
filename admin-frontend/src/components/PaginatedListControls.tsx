import type { ReactNode } from "react";
import { ListControls } from "./ListControls";

interface PaginatedListControlsProps<T> {
  /** The paginated query result. When undefined (first load / error) nothing renders. */
  data: { total: number; items: T[] } | undefined;
  /** Offset of the current page, from `usePagination`. */
  offset: number;
  pageSize: number;
  onPageSizeChange: (size: number) => void;
  /** Filters rendered at the far left, before the item count. */
  filters?: ReactNode;
  /** Extra controls on the right (e.g. the member list's column picker). */
  children?: ReactNode;
  /** See {@link ListControls}: folds the filters on mobile. */
  activeFilterCount?: number;
}

/**
 * Thin wrapper over {@link ListControls} for the common case of an API-paginated
 * list: it applies the `data ? … : null` guard and derives `total`/`count` from the
 * query result, so pages no longer repeat that boilerplate. Lists that paginate
 * client-side (their `total`/`count` don't come from a `{ total, items }` payload)
 * should keep using `ListControls` directly.
 */
export function PaginatedListControls<T>({
  data,
  offset,
  pageSize,
  onPageSizeChange,
  filters,
  children,
  activeFilterCount,
}: PaginatedListControlsProps<T>) {
  if (!data) return null;
  return (
    <ListControls
      total={data.total}
      offset={offset}
      count={data.items.length}
      pageSize={pageSize}
      onPageSizeChange={onPageSizeChange}
      filters={filters}
      activeFilterCount={activeFilterCount}
    >
      {children}
    </ListControls>
  );
}
