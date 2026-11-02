import { useState } from "react";

/**
 * Offset/page-size state shared by every paginated list.
 *
 * - `setPageSize` also resets to the first page, so changing the window never
 *   leaves you on an out-of-range offset.
 * - `resetOffset` is what filter/search/sort changes should call to jump back to
 *   page 1 (a new filter invalidates the current page position).
 */
export function usePagination(defaultSize = 25) {
  const [pageSize, setPageSizeRaw] = useState<number>(defaultSize);
  const [offset, setOffset] = useState(0);

  function setPageSize(size: number) {
    setPageSizeRaw(size);
    setOffset(0);
  }

  function resetOffset() {
    setOffset(0);
  }

  return { pageSize, setPageSize, offset, setOffset, resetOffset };
}
